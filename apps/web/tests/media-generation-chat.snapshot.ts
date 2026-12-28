/** Replay owner Chat against the built Web profile and a loopback BeeAPI fixture. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { prepareSessionSnapshotFixtureForComparison } from '@deepseek-ai/dsh-llm-replay'
import {
  fixtureContext, formatSystemPromptSnapshot, formatToolSchemasSnapshot, latestPersistedSessionPaths,
  normalizedSystemPrompts, normalizedToolSchemas, normalizeSessionSnapshots, redactSessionSnapshotIds,
  scrubSessionSnapshot, sessionFixtureFiles, sessionHeaderVersion, sessionFixtureName, tokenizeSessionFixtureCwd,
} from '@deepseek-ai/dsh-session-snapshot'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'

const repo = new URL('../../../', import.meta.url)
const fixtureDir = fileURLToPath(new URL('snapshots/web/media-generation-chat/', repo))
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGhcAAAAASUVORK5CYII=', 'base64')
const credential = 'snapshot-media-key'

interface Result {
  readonly taskId: string
  readonly state: string
  readonly assets: readonly { id: string; mime: string; size: number }[]
}

function persistedPrompts(log: string): string[] {
  return log.trimEnd().split('\n').flatMap((line) => {
    const event = JSON.parse(line) as { type: string; data?: { source?: { kind: string }; content?: { type: string; text: string }[] } }
    return event.type === 'user/message' && event.data?.source?.kind === 'user'
      ? [event.data.content?.filter(block => block.type === 'text').map(block => block.text).join('') ?? '']
      : []
  })
}

function mediaResult(log: string, name: string): Result | undefined {
  const records = log.trimEnd().split('\n').map(line => JSON.parse(line) as {
    type: string
    data?: { name?: string; callId?: string; message?: { toolCallId?: string; isError?: boolean }; meta?: Result }
  })
  const callId = records.find(event => event.type === 'tool/call' && event.data?.name === name)?.data?.callId
  const event = records.find(event => event.type === 'tool/result' && event.data?.message?.toolCallId === callId)
  if (event === undefined || callId === undefined) throw new Error(`Missing ${name} result\n${log.slice(-6000)}`)
  expect(event.data?.message?.isError, JSON.stringify(event)).toBe(false)
  return event.data?.meta
}

it.skipIf(process.env.DSH_SNAPSHOT === 'record')('replays an owner Chat image submission and reads its published asset', async ({ signal }) => {
  const [selected] = sessionFixtureFiles(await readdir(fixtureDir))
  if (selected === undefined) throw new Error('Missing media Chat Session fixture')
  const fixture = join(fixtureDir, selected.name)
  const expected = await readFile(fixture, 'utf8')
  const [generate, inspect] = persistedPrompts(expected)
  if (!generate || !inspect) throw new Error('Media Chat Session must contain a generation prompt and a task status prompt')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-media-chat-')))
  const requests: { method: string | undefined; path: string | undefined; authorization: string | undefined; body: unknown }[] = []
  let finishVideo = false
  let videoRequests = 0
  const video = await readFile(new URL('./fixtures/media-canvas-sample.mp4', import.meta.url))
  const provider = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      if (request.headers.authorization === `Bearer ${credential}`) {
        if (request.method === 'POST' && request.url === '/v1/videos') {
          videoRequests++
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ id: 'video-fixture' }))
          return
        }
        if (request.method === 'GET' && request.url === '/v1/videos/video-fixture') {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ status: finishVideo ? 'completed' : 'in_progress' }))
          return
        }
        if (request.method === 'GET' && request.url === '/v1/videos/video-fixture/content' && finishVideo) {
          response.writeHead(200, { 'content-type': 'video/mp4' })
          response.end(video)
          return
        }
      }
      const matches = request.method === 'POST' && request.url === '/v1/images/generations'
        && request.headers.authorization === `Bearer ${credential}`
        && request.headers['content-type'] === 'application/json'
      const parsed: unknown = matches ? JSON.parse(body) : body
      requests.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body: parsed })
      response.writeHead(matches ? 200 : 400, { 'content-type': 'application/json' })
      response.end(JSON.stringify(matches ? { data: [{ b64_json: image.toString('base64') }] } : { error: 'Unexpected fixture request' }))
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      provider.once('error', reject)
      provider.listen(0, '127.0.0.1', () => {
        provider.removeListener('error', reject)
        resolve()
      })
    })
    const address = provider.address()
    if (address === null || typeof address === 'string') throw new Error('Media fixture did not bind loopback')
    const cwd = join(root, 'workspace')
    const sessions = join(root, 'sessions')
    const patch = join(root, 'media-chat.patch.yml')
    await mkdir(cwd)
    await writeFile(patch, JSON.stringify([
      ...['hmr', 'llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-title-llm', 'session-telemetry-otel',
        'session-log-deepseek', 'action-cards', 'creation-recommendations', 'plugin-recommendations', 'harness-dev-context',
        'ui-cua', 'cua-runtime'].map(id => ({ id, disabled: true })),
      { id: 'session-persistence-jsonl', config: { root: sessions, compression: 'none' } },
      { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
      // The media tools mount globally. The test preset excludes unrelated tool and time context.
      { id: 'preset-standard', config: { id: 'standard', plugins: [] } },
      { insert: [
        {
          id: 'media-generation',
          name: new URL('packages/llm/media-generation/lib/index.js', repo).href,
          config: {
            directory: join(root, 'media'),
            connections: [{ id: 'fixture', version: '1', baseUrl: `http://127.0.0.1:${address.port}`, credential: 'DSH_MEDIA_CHAT_FIXTURE_KEY' }],
            models: [
              { id: 'fixture-image', connectionId: 'fixture', model: 'fixture-image', operations: ['image.generate'], formats: ['png'] },
              { id: 'fixture-video', connectionId: 'fixture', model: 'fixture-video', operations: ['video.from_image'] },
            ],
            defaults: { 'image.generate': 'fixture-image', 'video.from_image': 'fixture-video' },
          },
        },
        { id: 'media-generation-tools', name: new URL('packages/llm/media-generation/lib/tools.js', repo).href },
        { id: 'media-generation-web', name: new URL('packages/llm/media-generation/lib/web.js', repo).href },
      ] },
      { insert: [{
        name: new URL('packages/test-support/llm-replay/lib/index.js', repo).href,
        config: { file: fixture, overrideFile: join(fixtureDir, 'replay.override.json'), providers: [
          { id: 'deepseek-official', models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }] },
        ] },
      }] },
    ]))
    const launch = resolveExampleLaunch({
      srcBin: fileURLToPath(new URL('apps/cli/src/bin.ts', repo)),
      mode: 'lib',
      configArgs: ['--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'],
      env: {
        DSH_HOME: join(root, 'home'), DSH_AGENTS_HOME: join(root, 'agents'), DSH_BUNDLED_SKILL_DIR: join(root, 'skills'),
        DSH_MEDIA_CHAT_FIXTURE_KEY: credential,
        DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: undefined, NODE_OPTIONS: undefined,
      },
    })
    function openWeb() {
      const child = execa(launch.command, launch.args, {
        cwd, env: launch.env, reject: false, forceKillAfterDelay: 10_000, timeout: 110_000,
      })
      const lines = createInterface({ input: child.stdout })
      const ready = Promise.withResolvers<string>()
      lines.on('line', (line) => {
        const url = /dsh web: (http:\/\/\S+)/u.exec(line)?.[1]
        if (url !== undefined) ready.resolve(url)
      })
      const address = Promise.race([
        ready.promise,
        child.then((result) => { throw new Error(`Web exited before readiness (${result.exitCode}): ${result.stderr}`) }),
      ])
      return { child, lines, address }
    }
    async function stopWeb(server: ReturnType<typeof openWeb>): Promise<void> {
      server.child.kill('SIGTERM')
      const result = await server.child
      // Windows terminates the process directly when the parent sends SIGTERM.
      if (process.platform === 'win32' && result.signal === 'SIGTERM') return
      expect(result.signal, result.stderr).toBeUndefined()
      expect(result.exitCode, result.stderr).toBe(0)
    }
    let active = openWeb()
    const endpoint = async (launchUrl: string) => {
      const login = await fetch(launchUrl, { redirect: 'manual', signal })
      expect(login.status).toBe(303)
      const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
      if (cookie === undefined) throw new Error('Web did not issue an owner cookie')
      return (path: string, init: RequestInit = {}): Promise<Response> => {
        const headers = new Headers(init.headers)
        headers.set('cookie', cookie)
        return fetch(new URL(path, launchUrl), { ...init, signal, headers })
      }
    }
    try {
      const launchUrl = await active.address
      const host = await endpoint(launchUrl)
      const rpc = async <T>(method: string, request: object): Promise<T> => {
        const response = await host(`/api/${method}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args: { request } } }),
        })
        const result = await response.json() as { result: { ok: true; value: T } | { ok: false; error: unknown } }
        if (!result.result.ok) throw new Error(`${method}: ${JSON.stringify(result.result.error)}`)
        return result.result.value
      }
      const { workspace: { workspaceId } } = await rpc<{ workspace: { workspaceId: string } }>('workspace/create', { path: cwd })
      expect(workspaceId).toEqual(expect.any(String))
      const models = await host(`/api/media.models?${new URLSearchParams({ workspaceId })}`)
      expect(models.status).toBe(200)
      expect(await models.json()).toMatchObject({
        models: [
          { id: 'fixture-image', operations: ['image.generate'], formats: ['png'] },
          { id: 'fixture-video', operations: ['video.from_image'] },
        ],
        defaults: { 'image.generate': 'fixture-image', 'video.from_image': 'fixture-video' },
      })
      const { sessionId } = await rpc<{ sessionId: string }>('session/create', { workspaceId })
      const submit = (text: string) => rpc('session/prompt', {
        sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }], clientTimeZone: 'UTC',
      })
      let raw = ''
      const waitForTurn = async (turn: number): Promise<void> => {
        try {
          await expect.poll(async () => {
            signal.throwIfAborted()
            const paths = await readdir(sessions, { recursive: true })
            const [log] = latestPersistedSessionPaths(paths).filter(path => path.split(/[/\\]/u).includes(sessionId))
            if (log === undefined) return false
            raw = await readFile(join(sessions, log), 'utf8')
            return raw.split('\n').slice(0, -1).some((line) => {
              const event = JSON.parse(line) as { type: string; data?: { turn?: number } }
              return event.type === 'turn/end' && event.data?.turn === turn
            })
          }, { timeout: 10_000 }).toBe(true)
        } catch (cause) {
          throw new Error(`No persisted end for turn ${turn}: ${JSON.stringify(await readdir(sessions, { recursive: true }))}\n${raw.slice(-9000)}`, { cause })
        }
      }
      await submit(generate)
      await waitForTurn(1)
      const pending = mediaResult(raw, 'generate_image')
      if (pending === undefined) throw new Error('Generation did not publish a Chat task ID')
      expect(pending.taskId).toEqual(expect.any(String))
      expect(pending).toMatchObject({ state: 'queued', assets: [] })
      const taskQuery = new URLSearchParams({ workspaceId, taskId: pending.taskId })
      await expect.poll(async () => {
        const response = await host(`/api/media.task?${taskQuery}`)
        if (!response.ok) throw new Error(`media.task returned ${response.status}: ${await response.text()}`)
        return (await response.json() as { state: string }).state
      }, { timeout: 30_000 }).toBe('succeeded')
      await submit(inspect)
      await waitForTurn(2)
      const result = mediaResult(raw, 'get_media_task')
      const asset = result?.assets[0]
      if (asset === undefined) throw new Error('Task inspection did not publish an asset ID')
      expect(asset.id).toEqual(expect.any(String))
      expect(result).toMatchObject({ taskId: pending.taskId, state: 'succeeded', assets: [{ mime: 'image/png', size: image.length }] })
      const mediaResponse = await host(`/api/media.asset?${new URLSearchParams({ workspaceId, assetId: asset.id })}`)
      expect(mediaResponse.status).toBe(200)
      expect(Buffer.from(await mediaResponse.arrayBuffer())).toEqual(image)
      expect(requests).toEqual([{
        method: 'POST', path: '/v1/images/generations', authorization: `Bearer ${credential}`,
        body: { model: 'fixture-image', prompt: 'An orange circle on a blue square.', n: 1, output_format: 'png' },
      }])

      const ctx = { cwd, sessionIds: [sessionId] }
      const [prompt, ...morePrompts] = normalizedSystemPrompts(raw, ctx)
      const [tools, ...moreTools] = normalizedToolSchemas(raw, ctx)
      if (prompt === undefined || tools === undefined) throw new Error('Media Chat did not reach model request assembly')
      const pins = [
        ['system-prompt.expected.md', formatSystemPromptSnapshot(prompt, morePrompts)],
        ['tool-schemas.expected.json', formatToolSchemasSnapshot(tools, moreTools)],
      ] as const
      // Runtime context quotes the directory before it is written as JSONL.
      const reminderCwd = JSON.stringify(cwd).slice(1, -1)
      const serializedReminderCwd = JSON.stringify(reminderCwd).slice(1, -1)
      const portable = tokenizeSessionFixtureCwd(raw.replaceAll(serializedReminderCwd, '{{cwd}}'), cwd)
      if (process.env.DSH_SNAPSHOT === 'refresh') {
        const [normalized] = redactSessionSnapshotIds([scrubSessionSnapshot(prepareSessionSnapshotFixtureForComparison(portable))])
        if (normalized === undefined) throw new Error('Media Chat had no persisted Session')
        await writeFile(join(fixtureDir, sessionFixtureName(0, sessionHeaderVersion(raw, fixture))), normalized)
        await Promise.all(pins.map(([file, contents]) => writeFile(join(fixtureDir, file), contents)))
      } else {
        expect(normalizeSessionSnapshots([portable], ctx))
          .toEqual(normalizeSessionSnapshots([expected], fixtureContext(expected)))
        for (const [file, contents] of pins) expect(contents, file).toBe(await readFile(join(fixtureDir, file), 'utf8'))
      }
      const submitted = await host(`/api/media.submit?${new URLSearchParams({ workspaceId })}`, {
        method: 'POST', headers: { origin: new URL(launchUrl).origin, 'content-type': 'application/json' },
        body: JSON.stringify({ operationId: randomUUID(), request: { operation: 'video.from_image', prompt: 'Animate this image', input: asset.id } }),
      })
      expect(submitted.status).toBe(200)
      const queued = await submitted.json() as { id: string }
      const lookup = new URLSearchParams({ workspaceId, taskId: queued.id })
      async function taskStatus(fetchMedia: typeof host) {
        const response = await fetchMedia(`/api/media.task?${lookup}`)
        if (!response.ok) throw new Error(`Video task returned ${response.status}`)
        return await response.json() as { state: string; assets: { id: string }[] }
      }
      await expect.poll(async () => (await taskStatus(host)).state).toBe('remote_running')
      active.lines.close()
      await stopWeb(active)
      finishVideo = true
      active = openWeb()
      const restarted = await endpoint(await active.address)
      await expect.poll(async () => (await taskStatus(restarted)).state, { timeout: 10_000 }).toBe('succeeded')
      const videoAsset = (await taskStatus(restarted)).assets[0]
      if (videoAsset === undefined) throw new Error('Restarted task did not publish the video')
      const downloaded = await restarted(`/api/media.asset?${new URLSearchParams({ workspaceId, assetId: videoAsset.id })}`)
      expect(downloaded.status).toBe(200)
      expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(video)
      expect(videoRequests).toBe(1)
      await stopWeb(active)
    } catch (cause) {
      active.child.kill('SIGTERM')
      const result = await active.child
      const output = `${result.stdout}\n${result.stderr}`.replace(/([?&]token=)[A-Za-z0-9_-]+/gu, '$1<redacted>')
      throw new Error(output, { cause })
    } finally {
      active.lines.close()
    }
  } finally {
    try {
      if (provider.listening) await new Promise<void>((resolve, reject) => {
        provider.close((error) => { if (error === undefined) resolve(); else reject(error) })
        provider.closeAllConnections()
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})
