/** Exercise typed provider models and the opt-in canvas through the Web profile. */
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, openSettings, saveFailureShot } from './support.ts'

it.skipIf(process.env.DSH_SNAPSHOT === 'record')('routes typed models saved in the provider editor and keeps canvas opt-in', async () => {
  const submissions: { path: string; body: unknown }[] = []
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGhcAAAAASUVORK5CYII='
  const video = await readFile(new URL('./fixtures/media-canvas-sample.mp4', import.meta.url))
  async function serveMedia(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== 'Bearer fixture-only-key') {
      response.writeHead(401).end()
      return
    }
    if (request.method === 'POST' && (request.url === '/v1/images/generations' || request.url === '/v1/videos')) {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array))
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString())
      submissions.push({ path: request.url, body })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(
        request.url === '/v1/videos' ? { id: 'canvas-video' } : { data: [{ b64_json: png }] },
      ))
    } else if (request.url === '/v1/videos/canvas-video') {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"completed"}')
    } else if (request.url === '/v1/videos/canvas-video/content') {
      response.writeHead(200, { 'content-type': 'video/mp4' }).end(video)
    } else response.writeHead(404).end()
  }
  const provider = createServer((request, response) => {
    void serveMedia(request, response).catch(() => { response.destroy() })
  })
  await new Promise<void>((resolve, reject) => {
    provider.once('error', reject)
    provider.listen(0, '127.0.0.1', () => { provider.off('error', reject); resolve() })
  })
  onTestFinished(() => new Promise<void>((resolve, reject) => {
    provider.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  }))
  const address = provider.address()
  if (address === null || typeof address === 'string') throw new Error('The media fixture did not bind loopback')
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-media-generation-default'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  async function openModels(): Promise<void> {
    await openSettings(page, 'en')
    await settings.getByRole('button', { name: 'Models', exact: true }).click()
    expect(await settings.getByRole('heading', { name: 'Media generation models', exact: true }).count()).toBe(0)
  }
  await openModels()
  await settings.getByRole('button', { name: 'Add model provider' }).click()
  await settings.getByRole('tab', { name: 'Custom model API' }).click()
  const custom = settings.getByRole('tabpanel', { name: 'Custom model API' })
  await custom.getByLabel('Provider ID', { exact: true }).fill('media-fixture')
  await custom.getByLabel('Display name', { exact: true }).fill('Media fixture')
  await custom.getByLabel('Base URL', { exact: true }).fill(`http://127.0.0.1:${address.port}/v1`)
  await custom.getByLabel('API protocol', { exact: true }).selectOption('openai-responses')
  await custom.getByLabel('API key', { exact: true }).fill('fixture-only-key')
  const rows = [['chat-model', 'llm'], ['image-model', 'image'], ['video-model', 'video'], ['embedding-model', 'embedding']] as const
  for (const [offset, [model, type]] of rows.entries()) {
    const position = offset + 1
    await custom.getByRole('button', { name: 'Add model', exact: true }).click()
    await custom.getByLabel(`Model ID ${position}`, { exact: true }).fill(model)
    const select = custom.getByLabel(`Model type ${position}`, { exact: true })
    expect(await select.inputValue()).toBe('llm')
    if (type !== 'llm') await select.selectOption(type)
  }
  await custom.getByRole('button', { name: 'Create provider', exact: true }).click()
  const edit = settings.getByRole('button', { name: 'Edit Media fixture (media-fixture)', exact: true })
  await edit.waitFor()
  await expect(scaffold.ctx.llm.resolveModelInfo('media-fixture', 'chat-model')).resolves.toBeDefined()
  for (const model of ['image-model', 'video-model', 'embedding-model']) {
    await expect(scaffold.ctx.llm.resolveModelInfo('media-fixture', model)).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  }
  await edit.click()
  const modelList = settings.getByRole('region', { name: 'Models', exact: true })
  for (const [offset, type] of ['llm', 'image', 'video', 'embedding'].entries()) {
    const position = offset + 1
    await modelList.getByRole('button', { name: `Model options ${position}`, exact: true }).click()
    expect(await modelList.getByLabel(`Model type ${position}`, { exact: true }).inputValue()).toBe(type)
  }
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })

  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  const [workspace] = scaffold.ctx.workspaceRegistry.list()
  if (workspace === undefined) throw new Error('Workspace selection did not persist')
  const coordinates = new URLSearchParams({ workspaceId: workspace.id })
  const modelsUrl = new URL(`/api/media.models?${coordinates}`, page.url()).href
  const catalog = await page.request.get(modelsUrl)
  expect(catalog.status(), await catalog.text()).toBe(200)
  expect(await catalog.json()).toMatchObject({
    models: [
      { id: 'pi-ai:media-fixture/image-model', model: 'image-model', operations: ['image.generate', 'image.edit'] },
      { id: 'pi-ai:media-fixture/video-model', model: 'video-model', operations: ['video.generate', 'video.from_image'] },
    ],
    defaults: { 'image.generate': 'pi-ai:media-fixture/image-model', 'video.generate': 'pi-ai:media-fixture/video-model' },
  })

  // The provider-list models use the provider's defaults. The explicit fixture rows exercise the actual option allowlists.
  const legacy = new URL('/api/media.settings', page.url())
  const settingsResponse = await page.request.get(legacy.href)
  const current = await settingsResponse.json() as { revision: string }
  const imageOptions = { sizes: ['1024x1024'], formats: ['png'], seconds: [], ratios: [], resolutions: [] }
  const videoOptions = { sizes: [], formats: [], seconds: [5], ratios: ['16:9'], resolutions: ['720p'] }
  const configured = await page.request.post(legacy.href, { headers: { origin: legacy.origin }, data: {
    revision: current.revision,
    connections: [{ id: 'test-media', baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'fixture-only-key', downloadOrigins: [], remoteCancellation: false }],
    models: [
      { id: 'image-options', model: 'image-model', connectionId: 'test-media', operations: ['image.generate'], ...imageOptions },
      { id: 'video-options', model: 'video-model', connectionId: 'test-media', operations: ['video.generate'], ...videoOptions },
    ],
    defaults: {},
  } })
  expect(configured.status(), await configured.text()).toBe(200)

  const graph = new URL(`/api/media.canvasGraph?${coordinates}`, page.url()).href
  expect((await page.request.get(graph)).status()).toBe(404)
  const nav = page.getByRole('navigation', { name: 'Global panels' })
  const canvas = nav.getByRole('button', { name: 'Infinite canvas', exact: true })
  expect(await canvas.count()).toBe(0)
  const pluginsButton = nav.getByRole('button', { name: 'Plugins', exact: true })
  const plugins = page.locator('[data-plugin-panel]')
  const toggle = plugins.locator('[data-plugin-package="@deepseek-ai/dsh-media-canvas"]').getByRole('switch')
  await pluginsButton.click()
  await plugins.getByRole('button', { name: 'More', exact: true }).click()
  await toggle.and(page.locator('[aria-checked="false"]')).waitFor()
  await toggle.click()
  await toggle.and(page.locator('[aria-checked="true"]')).waitFor()
  await canvas.click()
  const pictures = page.getByRole('tab', { name: 'Pictures', exact: true })
  const videos = page.getByRole('tab', { name: 'Videos', exact: true })
  await pictures.waitFor({ timeout: 8_000 }).catch(async (error: unknown) => {
    throw new Error(await page.locator('body').ariaSnapshot(), { cause: error })
  })
  const prompt = page.getByRole('tabpanel').getByRole('textbox', { name: 'Prompt', exact: true })
  const model = page.getByRole('tabpanel').getByRole('combobox', { name: 'Model', exact: true })
  await model.waitFor({ timeout: 8_000 }).catch(async (error: unknown) => {
    throw new Error(await page.locator('body').ariaSnapshot(), { cause: error })
  })
  await expect.poll(() => model.inputValue()).toBe('pi-ai:media-fixture/image-model')
  await model.selectOption('image-options')
  const panel = page.getByRole('tabpanel')
  await panel.getByLabel('Size', { exact: true }).selectOption('1024x1024')
  await panel.getByLabel('Format', { exact: true }).selectOption('png')
  await prompt.fill('Draw a blue paper boat')
  await videos.click()
  await expect.poll(() => model.inputValue()).toBe('pi-ai:media-fixture/video-model')
  await model.selectOption('video-options')
  await panel.getByLabel('Duration', { exact: true }).selectOption('5')
  await panel.getByLabel('Aspect ratio', { exact: true }).selectOption('16:9')
  await panel.getByLabel('Resolution', { exact: true }).selectOption('720p')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.keyboard.press('Escape')
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(await panel.getByLabel('Resolution', { exact: true }).inputValue()).toBe('720p')
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await prompt.fill('A paper boat sailing')
  await pictures.click()
  expect(await prompt.inputValue()).toBe('Draw a blue paper boat')
  await page.getByRole('button', { name: 'Generate image', exact: true }).click()
  const preview = page.getByRole('region', { name: 'Preview', exact: true })
  await preview.locator('img').waitFor()
  await videos.click()
  expect(await prompt.inputValue()).toBe('A paper boat sailing')
  await page.getByRole('button', { name: 'Generate video', exact: true }).click()
  await preview.locator('video').waitFor()
  expect(submissions).toEqual([
    { path: '/v1/images/generations', body: { model: 'image-model', prompt: 'Draw a blue paper boat', n: 1, size: '1024x1024', output_format: 'png' } },
    { path: '/v1/videos', body: { model: 'video-model', prompt: 'A paper boat sailing', seconds: 5, ratio: '16:9', resolution: '720p' } },
  ])
  await page.getByRole('button', { name: 'Open graph', exact: true }).click()
  await page.getByText('Add a node to begin', { exact: true }).waitFor()

  await pluginsButton.click()
  await toggle.and(page.locator('[aria-checked="true"]')).waitFor()
  await toggle.click()
  await canvas.waitFor({ state: 'detached' })
  expect((await page.request.get(graph)).status()).toBe(404)
  expect(tripwire.pageErrors).toEqual([])
})
