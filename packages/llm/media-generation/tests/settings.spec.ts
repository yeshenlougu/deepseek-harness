/** Profile settings through real Loader reconciliation and authenticated media HTTP. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SettingsForms from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import type { ProviderMediaConnection, ProviderMediaModel, ProviderModelCatalog } from '../src/provider-catalog.ts'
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

const configuredModels = {
  provider: 'gateway', name: 'Existing gateway', ref: 'FIXTURE_MODEL_API_KEY',
  image: 'configured-image', video: 'configured-video',
}

const modelSource = {
  Config: z.object({ providers: z.dict(z.object({
    api: z.string(), apiKeyEnv: z.string(), baseURL: z.string(),
    models: z.array(z.object({ id: z.string(), name: z.string() })),
  })).volatile() }),
  inject: ['llm'],
  apply(ctx: Context) {
    ctx.llm.registerConfigurableProviders([{
      provider: configuredModels.provider, displayName: configuredModels.name,
      settingsNs: 'fixture-llm', settingsPath: ['providers', configuredModels.provider],
    }])
  },
}

async function fixture(catalog?: ProviderModelCatalog, modelEndpoint?: string) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'media-settings-')))
  const dir = join(home, 'profiles', 'test')
  const directory = join(home, 'media')
  const anchor = join(home, 'package.json')
  let root: Awaited<ReturnType<typeof boot>> | undefined
  onTestFinished(async () => {
    try { await root?.fiber.dispose() }
    finally { rmSync(home, { recursive: true, force: true }) }
  })
  initProfile(dir, ['media-fixture'])
  const bundle = join(dir, 'node_modules', 'media-fixture')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(anchor, '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'media-fixture', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    { id: 'config-editor', name: 'cordis:editor' },
    { id: 'credentials-local', name: 'cordis:credentials', config: { path: join(home, 'credentials.yml'), dshHome: home, watch: false } },
    { id: 'connection', name: 'cordis:connection' },
    ...modelEndpoint === undefined ? [] : [
      { id: 'settings', name: 'cordis:settings' },
      { id: 'llm', name: 'cordis:llm' },
      { id: 'fixture-llm', name: 'cordis:modelSource', config: { providers: { [configuredModels.provider]: {
        api: 'openai-responses', apiKeyEnv: configuredModels.ref, baseURL: modelEndpoint,
        models: [{ id: configuredModels.image, name: 'Image model' }, { id: configuredModels.video, name: 'Video model' }],
      } } } },
    ],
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
      if (catalog) ctx.provide('providerModelCatalog', catalog)
      Object.assign(ctx.loader.builtins, {
        editor: ConfigEditor, credentials: LocalCredentials, connection: Connection, media: MediaGeneration, mediaWeb: Web,
        settings: SettingsForms, llm: LlmRuntime, modelSource,
      })
    })
    root = ctx
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const guest = ctx.connection.createPeer({ principal: { kind: 'test-media-settings-guest' } })
    const read = () => shared.fetch(new Request(new URL(route, origin)), peer)
    const tryGuest = () => shared.fetch(new Request(new URL(route, origin)), guest)
    const settings = async () => mediaSettingsViewSchema.parse(await (await read()).json())
    const models = async (): Promise<unknown> => {
      const url = new URL('/api/media.models', origin)
      url.searchParams.set('workspaceId', scope.workspaceId)
      const response = await shared.fetch(new Request(url), peer)
      expect(response.status).toBe(200)
      return response.json()
    }
    const post = (edit: MediaSettingsEdit, requestOrigin = origin) => shared.fetch(new Request(new URL(route, origin), {
      method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1:3080', origin: requestOrigin }, body: JSON.stringify(edit),
    }), peer)
    return { ctx, settings, models, post, tryGuest }
  }
  return { start, patchPath, existing }
}

it('imports image and video operations from a Models route without copying its key', async () => {
  const baseUrl = 'https://gateway.example'
  const { start, patchPath } = await fixture(undefined, `${baseUrl}/v1`)
  const { ctx, settings, post } = await start()
  expect((await settings()).modelProviders).toEqual([])
  const key = 'test-model-secret'
  await ctx.credentials.set(credentialRef(configuredModels.ref), key)
  const choices = await settings()
  expect(choices.modelProviders).toEqual([{ id: configuredModels.provider, name: configuredModels.name, baseUrl,
    models: [{ id: configuredModels.image, name: 'Image model' }, { id: configuredModels.video, name: 'Video model' }] }])
  expect(JSON.stringify(choices)).not.toContain(configuredModels.ref)
  expect(JSON.stringify(choices)).not.toContain(key)
  const linked = { ...provider, providerId: configuredModels.provider, baseUrl }
  const edit: MediaSettingsEdit = {
    revision: choices.revision, connections: [linked],
    models: [
      { ...imageModel, model: configuredModels.image, operations: ['image.generate'] },
      { ...imageModel, id: 'video', model: configuredModels.video, operations: ['video.generate'] },
    ],
    defaults: { 'image.generate': 'image', 'video.generate': 'video' },
  }
  expect((await post({ ...edit, connections: [{ ...linked, baseUrl: 'https://other.example' }] })).status).toBe(409)
  expect((await post(edit)).status).toBe(200)
  expect((await settings()).connections).toEqual([{ ...linked, keyConfigured: true }])
  expect(readFileSync(patchPath, 'utf8')).not.toContain(key)
  expect(await ctx.credentials.listRecords()).toEqual([])
  expect(ctx.mediaGeneration.resolve(scope, { operation: 'image.generate', prompt: 'An oak' }).model).toBe(configuredModels.image)
  expect(ctx.mediaGeneration.resolve(scope, { operation: 'video.generate', prompt: 'An oak' }).model).toBe(configuredModels.video)
})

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

const firstRoute = { provider: 'first', baseURL: 'https://first.example', credentialRef: credentialRef('FIRST_MEDIA_KEY') }
const secondRoute = { provider: 'second', baseURL: 'https://second.example', credentialRef: credentialRef('SECOND_MEDIA_KEY') }
const firstImage = { ...firstRoute, model: 'acme/image', name: 'First image', type: 'image' } as const
const secondImage = { ...secondRoute, model: 'acme/image', name: 'Second image', type: 'image' } as const
const video = { ...secondRoute, model: 'acme-video', name: 'Second video', type: 'video' } as const

it('uses provider and model order for defaults alongside the legacy settings roster', async () => {
  const alternate = { ...firstImage, model: 'alternative', name: 'Other image' }
  const routes = [firstRoute, secondRoute]
  let rows: readonly ProviderMediaModel[] = [firstImage, alternate, video, secondImage]
  const { start } = await fixture({ listMediaModels: () => rows, listMediaConnections: () => routes })
  const { ctx, settings, models, post } = await start()
  const media = ctx.mediaGeneration
  const legacyId = 'pi-ai:first/acme%2Fimage'
  const firstId = `${legacyId}~`
  const secondId = 'pi-ai:second/acme%2Fimage'
  const videoId = 'pi-ai:second/acme-video'
  const initial = await settings()
  expect(initial).toMatchObject({ models: [], connections: [], defaults: {} })
  expect(media.listModels(scope).defaults['image.generate']).toBe(legacyId)
  expect(media.hasConfiguredOperation('image.generate', 'video.generate')).toBe(true)

  const edit: MediaSettingsEdit = {
    revision: initial.revision,
    connections: [{ ...provider, apiKey: 'legacy-test-key' }],
    models: [{ ...imageModel, id: legacyId, operations: [...imageModel.operations] }],
    defaults: { 'image.generate': legacyId },
  }
  expect((await post(edit)).status).toBe(200)
  const published = await models()
  expect(published).toMatchObject({
    models: [
      { id: legacyId, model: imageModel.model }, { id: firstId, model: firstImage.model, name: firstImage.name },
      { id: 'pi-ai:first/alternative' }, { id: videoId, model: video.model, name: video.name },
      { id: secondId, model: secondImage.model, name: secondImage.name },
    ],
    defaults: { 'image.generate': legacyId, 'image.edit': firstId, 'video.generate': videoId, 'video.from_image': videoId },
  })
  const publicJson = JSON.stringify(published)
  for (const privateValue of ['first.example', 'second.example', 'FIRST_MEDIA_KEY', 'SECOND_MEDIA_KEY', 'connectionId', 'legacy-test-key']) {
    expect(publicJson).not.toContain(privateValue)
  }
  expect((await settings()).models).toEqual(edit.models)
  expect((await settings()).defaults).toEqual(edit.defaults)
  expect(media.resolve(scope, { operation: 'image.generate', prompt: 'A river' }).model).toBe(imageModel.model)
  expect(media.resolve(scope, { operation: 'image.generate', modelConfigId: firstId, prompt: 'A river' }).model).toBe(firstImage.model)
  expect(media.resolve(scope, { operation: 'video.generate', prompt: 'A river' }).model).toBe(video.model)
  expect(() => media.resolve(scope, { operation: 'video.generate', prompt: 'A river', options: { seconds: 5 } }))
    .toThrow(expect.objectContaining({ code: 'MEDIA_BAD_REQUEST' }))
  expect(media.listModels(scope, 'image.edit').models.map(model => model.id)).toEqual([firstId, 'pi-ai:first/alternative', secondId])

  rows = [video, secondImage, firstImage, alternate]
  const updated = media.listModels(scope)
  expect(updated.defaults).toMatchObject({ 'image.generate': legacyId, 'image.edit': secondId, 'video.generate': videoId })
  expect(updated.models.find(model => model.name === firstImage.name)?.id).toBe(firstId)
})

it('recovers a saved provider task using its reference after the last media row is removed', async () => {
  let rows: readonly ProviderMediaModel[] = [video]
  const routes = [secondRoute]
  const { start } = await fixture({ listMediaModels: () => rows, listMediaConnections: () => routes })
  const { ctx, settings, post } = await start()
  const media = ctx.mediaGeneration
  const spec = media.resolve(scope, { operation: 'video.generate', prompt: 'A river' })
  await ctx.credentials.set(secondRoute.credentialRef, 'test-provider-key')
  const current = await settings()
  expect((await post({
    revision: current.revision,
    connections: [{ ...provider, id: spec.connectionId, apiKey: 'other-test-key', remoteCancellation: true }],
    models: [], defaults: {},
  })).status).toBe(200)
  await ctx.fiber.dispose()
  const ledger = new MediaLedger(media.storageDirectory)
  let taskId: string
  try {
    taskId = ledger.enqueue(scope, 'previous-generation', 'fingerprint', {
      spec, state: 'remote_running', reference: { kind: 'remote', id: 'provider-task' }, attempts: 0, nextAt: 0,
    }).id
  } finally { ledger.close() }

  rows = []
  const calls: string[] = []
  const remoteFetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = input instanceof Request ? input.url : typeof input === 'string' ? input : input.href
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-provider-key')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    calls.push(url)
    return url.endsWith('/content')
      ? new Response(Uint8Array.from([0, 0, 0, 0, 102, 116, 121, 112]), { headers: { 'content-type': 'video/mp4' } })
      : Response.json({ status: 'completed' })
  })
  vi.stubGlobal('fetch', remoteFetch)
  let reopened: Context | undefined
  try {
    reopened = (await start()).ctx
    const recovered = reopened.mediaGeneration
    expect(recovered.hasConfiguredOperation('video.generate')).toBe(false)
    await vi.waitFor(() => {
      expect(recovered.getTask(scope, taskId)).toMatchObject({ state: 'succeeded', assets: [{ mime: 'video/mp4' }] })
    })
    expect(calls).toEqual(['https://second.example/v1/videos/provider-task', 'https://second.example/v1/videos/provider-task/content'])
  } finally {
    try { await reopened?.fiber.dispose() } finally { vi.unstubAllGlobals() }
  }
})

it('fences a queued request during a provider change and routes a freshly resolved request', async () => {
  let routes: readonly ProviderMediaConnection[] = [firstRoute]
  let rows: readonly ProviderMediaModel[] = [firstImage]
  const { start } = await fixture({ listMediaModels: () => rows, listMediaConnections: () => routes })
  const { ctx } = await start()
  const release = Promise.withResolvers<undefined>()
  const lookup = vi.spyOn(ctx.credentials, 'resolve').mockImplementationOnce(async () => {
    await release.promise
    return { value: 'test-provider-key', source: 'fixture' }
  })
  const remoteFetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = input instanceof Request ? input.url : typeof input === 'string' ? input : input.href
    expect(url).toBe('https://replacement.example/v1/images/generations')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer replacement-test-key')
    expect(init?.body).toBe(JSON.stringify({ model: firstImage.model, prompt: 'A river', n: 1 }))
    return Response.json({ data: [{ b64_json: 'iVBORw0KGgo=' }] })
  })
  vi.stubGlobal('fetch', remoteFetch)
  try {
    const media = ctx.mediaGeneration
    const request = { operation: 'image.generate', prompt: 'A river' } as const
    const spec = media.resolve(scope, request)
    const task = media.submit(scope, 'one-generation', spec)
    await vi.waitFor(() => { expect(lookup).toHaveBeenCalledExactlyOnceWith(firstRoute.credentialRef) })
    const updated = { ...firstRoute, baseURL: 'https://replacement.example' }
    routes = [updated]
    rows = [{ ...firstImage, ...updated }]
    release.resolve(undefined)
    await vi.waitFor(() => {
      expect(media.getTask(scope, task.id)).toMatchObject({
        state: 'failed', failure: { code: 'MEDIA_UNAVAILABLE', stage: 'queued', action: 'review_configuration' },
      })
    })
    expect(remoteFetch).not.toHaveBeenCalled()
    const changedEndpoint = media.resolve(scope, request)
    expect(changedEndpoint.connectionVersion).not.toBe(spec.connectionVersion)

    const changedRoute = { ...updated, credentialRef: credentialRef('REPLACEMENT_MEDIA_KEY') }
    await ctx.credentials.set(changedRoute.credentialRef, 'replacement-test-key')
    routes = [changedRoute]
    rows = [{ ...firstImage, ...changedRoute }]
    const fresh = media.resolve(scope, request)
    expect(fresh.connectionVersion).not.toBe(changedEndpoint.connectionVersion)
    const generated = media.submit(scope, 'another-generation', fresh)
    await vi.waitFor(() => {
      expect(media.getTask(scope, generated.id)).toMatchObject({ state: 'succeeded', assets: [{ mime: 'image/png' }] })
    })
    expect(lookup).toHaveBeenLastCalledWith(changedRoute.credentialRef)
    expect(remoteFetch).toHaveBeenCalledOnce()
  } finally {
    release.resolve(undefined)
    try { await ctx.fiber.dispose() } finally {
      lookup.mockRestore()
      vi.unstubAllGlobals()
    }
  }
})
