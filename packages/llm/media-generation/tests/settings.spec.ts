/** Profile settings through real Loader reconciliation and authenticated media HTTP. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import MediaGeneration from '../src/index.ts'
import { MediaLedger } from '../src/ledger.ts'
import { mediaSettingsViewSchema, type MediaSettingsEdit } from '../src/settings-schema.ts'
import * as Web from '../src/web.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-media-settings-guest': { readonly kind: 'test-media-settings-guest' }
  }
}

const origin = 'http://127.0.0.1:3080'
const route = '/api/media.settings'
const scope = { actorId: 'owner', workspaceId: 'studio' }
const provider = { id: 'primary', baseUrl: 'https://provider.example', downloadOrigins: [], remoteCancellation: false }
const imageModel = {
  id: 'image', connectionId: provider.id, model: 'provider-image-v1', operations: ['image.generate'] as const,
  sizes: [], formats: [], seconds: [], ratios: [], resolutions: [],
}

async function fixture(beforeBoot?: (directory: string) => void) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'media-settings-')))
  const dir = join(home, 'profiles', 'test')
  const directory = join(home, 'media')
  const anchor = join(home, 'package.json')
  let root: Awaited<ReturnType<typeof boot>> | undefined
  onTestFinished(async () => {
    try { await root?.fiber.dispose() }
    finally { rmSync(home, { recursive: true, force: true }) }
  })
  beforeBoot?.(directory)
  initProfile(dir, ['media-fixture'])
  const bundle = join(dir, 'node_modules', 'media-fixture')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(anchor, '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'media-fixture', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    { id: 'config-editor', name: 'cordis:editor' },
    { id: 'credentials-local', name: 'cordis:credentials', config: { path: join(home, 'credentials.yml'), dshHome: home, watch: false } },
    { id: 'connection', name: 'cordis:connection' },
    { id: 'media-generation', name: 'cordis:media', config: { directory, pollIntervalMs: 650 } },
    { id: 'media-generation-web', name: 'cordis:mediaWeb' },
  ] }]))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const patchPath = join(dir, 'cordis.patch.yml')
  const existing = '# The owner can annotate the profile.\n- id: media-generation-web # preserve unrelated row\n  disabled: false\n'
  writeFileSync(patchPath, existing)
  const profile: ProfileContext = {
    name: 'test', startedBundles: ['media-fixture'], dir, patchPath, installAnchor: anchor, cwd: home, home,
    overlayPaths: [], telemetryDisabledEnv: undefined,
  }

  async function start() {
    const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (ctx) => {
      ctx.provide('profileContext', profile)
      ctx.provide('appReady', { onReady: (listener: () => void) => { listener(); return () => {} } })
      ctx.provide('workspaceRegistry', { list: () => [{ id: scope.workspaceId }] })
      Object.assign(ctx.loader.builtins, {
        editor: ConfigEditor, credentials: LocalCredentials, connection: Connection, media: MediaGeneration, mediaWeb: Web,
      })
    })
    root = ctx
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const guest = ctx.connection.createPeer({ principal: { kind: 'test-media-settings-guest' } })
    const read = () => shared.fetch(new Request(new URL(route, origin)), peer)
    const tryGuest = () => shared.fetch(new Request(new URL(route, origin)), guest)
    const settings = async () => mediaSettingsViewSchema.parse(await (await read()).json())
    const post = (edit: MediaSettingsEdit, requestOrigin = origin) => shared.fetch(new Request(new URL(route, origin), {
      method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1:3080', origin: requestOrigin }, body: JSON.stringify(edit),
    }), peer)
    return { ctx, settings, post, tryGuest }
  }
  return { start, patchPath, existing }
}

it('writes model defaults and a private key to the profile, then reloads them on restart', async () => {
  const { start, patchPath, existing } = await fixture()
  const { ctx, settings, post, tryGuest } = await start()
  expect((await tryGuest()).status).toBe(403)
  const media = ctx.mediaGeneration
  const originalFiber = ctx.configEditor.entries().find(row => row.options.id === 'media-generation')?.fiber
  expect(originalFiber).toBeDefined()
  const empty = await settings()
  expect(empty).toMatchObject({ connections: [], models: [], defaults: {}, writable: true })
  expect(media.hasConfiguredOperation()).toBe(false)
  const key = 'fake-private-api-key-for-test'
  const edit: MediaSettingsEdit = {
    revision: empty.revision, connections: [{ ...provider, apiKey: key }],
    models: [{ ...imageModel, operations: [...imageModel.operations] }], defaults: { 'image.generate': 'image' },
  }
  expect((await post(edit, 'https://other.example')).status).toBe(403)
  expect((await post({ ...edit, defaults: { 'video.generate': 'image' } })).status).toBe(400)
  expect(readFileSync(patchPath, 'utf8')).toBe(existing)
  expect(await ctx.credentials.listRecords()).toEqual([])

  const saved = await post(edit)
  expect(await saved.json()).toEqual({ saved: true })
  expect(ctx.configEditor.entries().find(row => row.options.id === 'media-generation')?.fiber === originalFiber).toBe(true)
  expect(media.resolve(scope, { operation: 'image.generate', prompt: 'Sketch a tree' }).model).toBe('provider-image-v1')
  const [secret] = await ctx.credentials.listRecords()
  assert.ok(secret)
  expect(await ctx.credentials.readRecord(secret.key)).toEqual({ kind: 'api-key', key })
  const patch = readFileSync(patchPath, 'utf8')
  expect(patch).toContain('preserve unrelated row')
  expect(patch).toContain('pollIntervalMs: 650')
  expect(patch).toContain(secret.key)
  expect(patch).not.toContain(key)
  const configured = await settings()
  expect(configured.connections).toEqual([{ ...provider, keyConfigured: true }])
  expect(JSON.stringify(configured)).not.toContain(secret.key)
  expect(JSON.stringify(configured)).not.toContain(key)
  expect((await post(edit)).status).toBe(409)
  expect((await post({ ...edit, revision: configured.revision, connections: [{ ...provider, baseUrl: 'https://new.example' }] })).status).toBe(400)
  await ctx.fiber.dispose()
  const reopened = await start()
  expect(await reopened.settings()).toEqual(configured)
  expect(reopened.ctx.mediaGeneration.hasConfiguredOperation('image.generate')).toBe(true)
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII='
  const providerFetch = vi.fn<typeof fetch>().mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : typeof input === 'string' ? input : input.href
    expect(url).toBe('https://provider.example/v1/images/generations')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`)
    const body = init?.body
    assert.ok(typeof body === 'string')
    expect(JSON.parse(body)).toMatchObject({ model: 'provider-image-v1' })
    return Promise.resolve(Response.json({ data: [{ b64_json: png }] }))
  })
  vi.stubGlobal('fetch', providerFetch)
  try {
    const executor = reopened.ctx.mediaGeneration
    const spec = executor.resolve(scope, { operation: 'image.generate', prompt: 'Sketch a tree' })
    const task = executor.submit(scope, 'fixture-generation', spec)
    await vi.waitFor(() => { expect(executor.getTask(scope, task.id).state).toBe('succeeded') })
    expect(providerFetch).toHaveBeenCalledTimes(1)
  } finally { vi.unstubAllGlobals() }
})

it('keeps a connection for an unfinished task while allowing model-only edits', async () => {
  const { start } = await fixture()
  const { ctx, settings, post } = await start()
  const initial = await settings()
  const connections = [{ ...provider, apiKey: 'test-key' }]
  const model = { ...imageModel, operations: [...imageModel.operations] }
  const models = [model]
  const defaults = { 'image.generate': 'image' }
  expect((await post({ revision: initial.revision, connections, models, defaults })).status).toBe(200)
  const configured = await settings()
  const media = ctx.mediaGeneration
  const original = media.resolve(scope, { operation: 'image.generate', prompt: 'A river' })
  await ctx.fiber.dispose()
  const ledger = new MediaLedger(media.storageDirectory)
  let taskId: string
  try {
    const task = ledger.enqueue(scope, 'queued', 'fingerprint', { spec: original, state: 'remote_running', reference: { kind: 'remote', id: 'task-remote' }, attempts: 0, nextAt: Date.now() + 3_600_000 })
    taskId = task.id
  } finally { ledger.close() }

  const reopened = await start()
  const removed = await reopened.post({ revision: configured.revision, connections: [], models: [], defaults: {} })
  expect(removed.status).toBe(409)
  expect(await removed.json()).toEqual({ error: 'MEDIA_SETTINGS_CONNECTION_IN_USE' })
  const rotated = await reopened.post({ revision: configured.revision, connections: [{ ...provider, apiKey: 'replacement-key' }], models, defaults })
  expect(rotated.status).toBe(409)
  expect(await reopened.ctx.credentials.listRecords()).toHaveLength(1)
  expect(reopened.ctx.mediaGeneration.getTask(scope, taskId).state).toBe('remote_running')
  expect((await reopened.post({ revision: configured.revision, connections: [provider], models: [{ ...model, model: 'provider-image-v2' }], defaults })).status).toBe(200)
  expect(reopened.ctx.mediaGeneration.getTask(scope, taskId).state).toBe('remote_running')
  expect(reopened.ctx.mediaGeneration.resolve(scope, { operation: 'image.generate', prompt: 'A river' })).toMatchObject({ model: 'provider-image-v2', connectionVersion: original.connectionVersion })
})
