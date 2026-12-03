import { once } from 'node:events'
import { createServer } from 'node:http'
import { assert, describe, expect, it, vi } from 'vitest'
import { createBeeApiProvider, type BeeApiConfig } from '../src/beeapi.ts'
import type { MediaSpec } from '../src/types.ts'

const site = 'https://beeapi.example'
const cdn = 'https://assets.example'
const signal = new AbortController().signal
const seed = Uint8Array.of(1, 2, 3)
const image = { bytes: seed, mime: 'image/png' }
const imageSpec: MediaSpec = {
  operation: 'image.generate', model: 'gpt-image-2', prompt: 'A seaside house', options: {},
  connectionId: 'connection', connectionVersion: 'version',
}
const videoSpec: MediaSpec = { ...imageSpec, operation: 'video.generate', model: 'grok-imagine-video-1.5' }

function fixture(responses: Array<Response | Error>, options: Partial<BeeApiConfig> = {}) {
  const requests: Request[] = []
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    requests.push(new Request(url, init))
    const response = responses.shift()
    if (!response) throw new Error('Unexpected request')
    if (response instanceof Error) throw response
    return response
  })
  const apiKey = vi.fn(async () => 'test-key')
  const provider = createBeeApiProvider({
    baseUrl: site, apiKey, downloadOrigins: [cdn], maxBytes: 16,
    remoteCancellation: false, fetch: fetcher, ...options,
  })
  return { provider, requests, fetcher, apiKey }
}

const failed = { name: 'MediaError', code: 'MEDIA_PROVIDER_FAILED' }
const rejected = { name: 'MediaError', code: 'MEDIA_PROVIDER_REJECTED' }

function expectPaid(request: Request, path: string): void {
  expect(request.url).toBe(`${site}${path}`)
  expect(request.method).toBe('POST')
  expect(request.redirect).toBe('error')
  expect(request.headers.get('authorization')).toBe('Bearer test-key')
  expect(request.headers.get('idempotency-key')).toBeNull()
}

function imageResult(b64_json = 'AQID'): Response {
  return Response.json({ data: [{ b64_json }] })
}

function mediaResponse(contentType: string, bytes: Uint8Array<ArrayBuffer> = seed): Response {
  return new Response(bytes, { headers: { 'Content-Type': contentType } })
}

function cancellableResponse(chunks: readonly Uint8Array[], headers: HeadersInit = {}): {
  response: Response
  cancel: ReturnType<typeof vi.fn>
} {
  const cancel = vi.fn()
  const queue = [...chunks]
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift()
      if (next) controller.enqueue(next)
    },
    cancel,
  })
  return { response: new Response(stream, { headers }), cancel }
}

describe('BeeAPI paid submissions', () => {
  it('sends one JSON image request and decodes bytes at the exact limit', async () => {
    const { provider, requests } = fixture([imageResult()], { maxBytes: seed.length })
    const spec = { ...imageSpec, options: { size: '1024x1024', format: 'png' as const, ratio: '16:9', resolution: '1k' } }
    const result = await provider.submit(spec, undefined, signal)
    expect(result).toMatchObject({ kind: 'bytes', value: { mime: 'image/png' } })
    expect(result.kind === 'bytes' && [...result.value.bytes]).toEqual([...seed])
    expect(requests).toHaveLength(1)
    const [request] = requests
    assert.isDefined(request)
    expectPaid(request, '/v1/images/generations')
    expect(request.headers.get('content-type')).toBe('application/json')
    expect(await request.json()).toEqual({
      model: spec.model, prompt: spec.prompt, n: 1, size: '1024x1024', output_format: 'png', aspect_ratio: '16:9', resolution: '1k',
    })
  })

  it('sends exactly one source file in a multipart image edit', async () => {
    const { provider, requests } = fixture([imageResult()], { maxBytes: seed.length })
    const spec = { ...imageSpec, operation: 'image.edit' as const, options: { format: 'jpeg' as const } }
    expect(await provider.submit(spec, image, signal)).toMatchObject({ kind: 'bytes', value: { mime: 'image/jpeg' } })
    expect(requests).toHaveLength(1)
    const [request] = requests
    assert.isDefined(request)
    expectPaid(request, '/v1/images/edits')
    expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
    const form = await request.formData()
    expect([...form.keys()]).toEqual(['model', 'prompt', 'n', 'output_format', 'image'])
    expect(form.get('model')).toBe(spec.model)
    expect(form.get('prompt')).toBe(spec.prompt)
    expect(form.get('n')).toBe('1')
    expect(form.get('output_format')).toBe('jpeg')
    const file = form.get('image')
    expect(file).toBeInstanceOf(File)
    if (!(file instanceof File)) throw new Error('Missing source file')
    expect(file.name).toBe('source.png')
    expect(file.type).toBe(image.mime)
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([...seed])
  })

  it('submits text and source-image video jobs as distinct single JSON requests', async () => {
    const spec = { ...videoSpec, options: { seconds: 8, ratio: '16:9', resolution: '720p', size: '1280x720' } }
    const { provider, requests } = fixture([
      Response.json({ id: 'task_text-1', status: 'queued' }, { status: 202 }),
      Response.json({ id: 'task_image-1', status: 'queued' }),
    ])
    await expect(provider.submit(spec, undefined, signal)).resolves.toEqual({ kind: 'remote', id: 'task_text-1' })
    await expect(provider.submit({ ...spec, operation: 'video.from_image' }, image, signal)).resolves.toEqual({ kind: 'remote', id: 'task_image-1' })
    expect(requests).toHaveLength(2)
    const fields = { model: spec.model, prompt: spec.prompt, ...spec.options }
    for (const request of requests) expectPaid(request, '/v1/videos')
    const [text, fromImage] = requests
    assert.isDefined(text)
    assert.isDefined(fromImage)
    expect(await text.json()).toEqual(fields)
    expect(await fromImage.json()).toEqual({ ...fields, input_reference: { image_url: 'data:image/png;base64,AQID' } })
  })

  it.each([400, 401, 403, 404, 405, 413, 415, 422])('classifies HTTP %i as a definite submission rejection', async (status) => {
    const { provider, requests } = fixture([Response.json({ error: 'Do not expose remote details' }, { status })])
    await expect(provider.submit(imageSpec, undefined, signal)).rejects.toMatchObject(rejected)
    expect(requests).toHaveLength(1)
  })

  it.each([302, 408, 429, 500, 502])('does not retry or assert non-acceptance after HTTP %i', async (status) => {
    const { provider, requests } = fixture([new Response(null, { status, headers: { location: 'https://unsafe.example/' } })])
    await expect(provider.submit(imageSpec, undefined, signal)).rejects.toMatchObject(failed)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.redirect).toBe('error')
  })

  it('does not retry an interrupted submission', async () => {
    const cause = new TypeError('connection closed after request was sent')
    const { provider, requests } = fixture([cause])
    await expect(provider.submit(imageSpec, undefined, signal)).rejects.toMatchObject({ ...failed, cause })
    expect(requests).toHaveLength(1)
  })

  it.each([
    ['non-object JSON', () => Response.json([])],
    ['invalid JSON', () => new Response('{')],
    ['missing result', () => Response.json({ data: [] })],
    ['extra images', () => Response.json({ data: [{ b64_json: 'AQID' }, { b64_json: 'AQID' }] })],
    ['noncanonical encoding', () => imageResult('AB==')],
    ['oversized decoded image', () => imageResult('AQIDBA==')],
    ['forbidden download origin', () => Response.json({ data: [{ url: 'https://assets.example.evil/asset' }] })],
    ['content length over budget', () => new Response('', { headers: { 'Content-Length': '99999' } })],
    ['missing body', () => new Response(null)],
  ])('does not retry malformed image success: %s', async (_label, response) => {
    const { provider, requests } = fixture([response()], { maxBytes: seed.length })
    await expect(provider.submit(imageSpec, undefined, signal)).rejects.toMatchObject(failed)
    expect(requests).toHaveLength(1)
  })

  it.each([undefined, { bytes: seed, mime: 'text/plain' }, { bytes: Uint8Array.of(), mime: image.mime }, { bytes: new Uint8Array(17), mime: image.mime }])(
    'rejects invalid source media before contacting the provider: %o', async (input) => {
      const { provider, requests, apiKey } = fixture([])
      await expect(provider.submit({ ...imageSpec, operation: 'image.edit' }, input, signal)).rejects.toMatchObject(rejected)
      expect(requests).toHaveLength(0)
      expect(apiKey).not.toHaveBeenCalled()
    },
  )

  it('measures outgoing metadata in UTF-8 bytes before sending', async () => {
    const { provider, requests } = fixture([])
    await expect(provider.submit({ ...imageSpec, prompt: '\u754c'.repeat(22_000) }, undefined, signal)).rejects.toMatchObject(rejected)
    expect(requests).toHaveLength(0)
  })

  it('does not issue a request when credential resolution fails', async () => {
    const cause = new Error('secret unavailable')
    const { provider, requests } = fixture([], { apiKey: async () => { throw cause } })
    await expect(provider.submit(imageSpec, undefined, signal)).rejects.toMatchObject({ ...rejected, cause })
    await expect(provider.query('task_1', signal)).rejects.toMatchObject({ ...failed, cause })
    expect(requests).toHaveLength(0)
  })

  it('does not dispatch when cancellation occurs during credential resolution', async () => {
    const controller = new AbortController()
    const { provider, requests } = fixture([], { apiKey: () => { controller.abort(); return 'test-key' } })
    await expect(provider.submit(imageSpec, undefined, controller.signal)).rejects.toBe(controller.signal.reason)
    expect(requests).toHaveLength(0)
  })
  it('rejects a malformed authorization value without dispatching', async () => {
    const { provider, requests } = fixture([], { apiKey: () => 'test-key\nother' })
    await expect(provider.submit(imageSpec, undefined, signal)).rejects.toMatchObject(rejected)
    expect(requests).toHaveLength(0)
  })

  it('preserves cancellation when the credential resolver fails after abort', async () => {
    const controller = new AbortController()
    const { provider, requests } = fixture([], { apiKey: async () => {
      controller.abort()
      throw new Error('lookup cancelled')
    } })
    await expect(provider.submit(imageSpec, undefined, controller.signal)).rejects.toBe(controller.signal.reason)
    expect(requests).toHaveLength(0)
  })

  it('preserves cancellation after dispatch and does not retry', async () => {
    const controller = new AbortController()
    const reason = new Error('test cancelled dispatch')
    const transport = vi.fn<typeof fetch>(async () => {
      controller.abort(reason)
      throw new TypeError('transport closed')
    })
    const { provider } = fixture([], { fetch: transport })
    await expect(provider.submit(imageSpec, undefined, controller.signal)).rejects.toBe(reason)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('does not follow a paid POST redirect using the production fetch implementation', async ({ onTestFinished }) => {
    const calls: unknown[] = []
    const server = createServer((request, response) => {
      calls.push([request.method, request.url, request.headers.authorization])
      request.resume()
      if (request.url === '/v1/images/generations') response.writeHead(307, { Location: '/unexpected' }).end()
      else response.writeHead(500).end()
    })
    onTestFinished(async () => {
      if (!server.listening) return
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    })
    await once(server.listen(0, '127.0.0.1'), 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a loopback port')
    const provider = createBeeApiProvider({
      baseUrl: `http://127.0.0.1:${address.port}`, apiKey: () => 'test-key', maxBytes: 16,
      downloadOrigins: [], remoteCancellation: false,
    })
    await expect(provider.submit(imageSpec, undefined, signal)).rejects.toMatchObject(failed)
    expect(calls).toEqual([['POST', '/v1/images/generations', 'Bearer test-key']])
  })
})

describe('BeeAPI result reads and remote cancellation', () => {
  it('downloads an allowlisted signed image URL without the API key', async () => {
    const url = `${cdn}/file?signature=literal%2Fvalue`
    const { provider, requests, apiKey } = fixture([Response.json({ data: [{ url }] }), mediaResponse('IMAGE/PNG; charset=binary')])
    await expect(provider.submit(imageSpec, undefined, signal)).resolves.toEqual({ kind: 'url', url })
    const result = await provider.fetchUrl(url, signal)
    expect(result.mime).toBe('image/png')
    expect([...result.bytes]).toEqual([...seed])
    expect(requests).toHaveLength(2)
    const [post, download] = requests
    assert.isDefined(post)
    expectPaid(post, '/v1/images/generations')
    expect(download).toMatchObject({ url, method: 'GET', redirect: 'error' })
    expect(download?.headers.get('authorization')).toBeNull()
    expect(apiKey).toHaveBeenCalledTimes(1)
  })

  it.each([
    'http://assets.example/a', 'https://assets.example:8443/a', 'https://not.assets.example/a',
    'https://user:pass@assets.example/a', 'https://assets.example/a#fragment', '//assets.example/a',
  ])('refuses an unsafe or unlisted result URL before dispatch: %s', async (url) => {
    const { provider, requests, apiKey } = fixture([])
    await expect(provider.fetchUrl(url, signal)).rejects.toMatchObject(failed)
    expect(requests).toHaveLength(0)
    expect(apiKey).not.toHaveBeenCalled()
  })

  it('refuses redirects on downloads even to an allowed origin', async () => {
    const { provider, requests } = fixture([Response.redirect(`${cdn}/next`)], { downloadOrigins: [cdn] })
    await expect(provider.fetchUrl(`${cdn}/first`, signal)).rejects.toMatchObject(failed)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.redirect).toBe('error')
  })

  it.each([
    ['queued', 'pending'], ['in_progress', 'pending'], ['completed', 'succeeded'],
    ['failed', 'failed'], ['cancelled', 'cancelled'], ['canceled', 'cancelled'],
  ])('queries an existing task and maps %s to %s', async (status, normalized) => {
    const { provider, requests } = fixture([Response.json({ status })])
    await expect(provider.query('task_1', signal)).resolves.toBe(normalized)
    expect(requests.map(request => [request.method, request.url, request.headers.get('authorization')])).toEqual([
      ['GET', `${site}/v1/videos/task_1`, 'Bearer test-key'],
    ])
  })

  it('does not interpret unknown status or task paths as a valid state', async () => {
    const { provider, requests } = fixture([Response.json({ status: 'different' }), Response.json({ id: '..' })])
    await expect(provider.query('task_1', signal)).rejects.toMatchObject(failed)
    await expect(provider.query('../images/generations', signal)).rejects.toMatchObject(failed)
    await expect(provider.submit(videoSpec, undefined, signal)).rejects.toMatchObject(failed)
    expect(requests.map(request => request.url)).toEqual([`${site}/v1/videos/task_1`, `${site}/v1/videos`])
  })

  it('downloads complete video bytes through the authenticated content endpoint', async () => {
    const { provider, requests } = fixture([mediaResponse('video/mp4')])
    const result = await provider.fetchRemote('task_1', signal)
    expect(result.mime).toBe('video/mp4')
    expect([...result.bytes]).toEqual([...seed])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe(`${site}/v1/videos/task_1/content`)
    expect(requests[0]?.method).toBe('GET')
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer test-key')
    expect(requests[0]?.headers.get('range')).toBeNull()
  })

  it('cancels oversized streams instead of reading them to completion', async () => {
    const { response, cancel } = cancellableResponse([new Uint8Array(0), seed, seed], { 'Content-Type': 'video/mp4', 'Content-Length': '3' })
    const { provider, requests } = fixture([response], { maxBytes: seed.length })
    await expect(provider.fetchRemote('task_1', signal)).rejects.toMatchObject(failed)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(response.body?.locked).toBe(false)
    expect(requests).toHaveLength(1)
  })

  it('still reports invalid media if cancelling its stream also fails', async () => {
    const cancel = vi.fn(() => { throw new Error('transport cleanup failed') })
    const response = new Response(new ReadableStream({ cancel }), { headers: { 'Content-Type': 'text/html' } })
    const { provider, requests } = fixture([response])
    await expect(provider.fetchRemote('task_1', signal)).rejects.toMatchObject(failed)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(requests).toHaveLength(1)
  })

  it('discards partial media when cancellation races a body read', async () => {
    const controller = new AbortController()
    const reason = new Error('test cancelled body read')
    const cancel = vi.fn()
    const body = new ReadableStream({
      pull(stream) {
        controller.abort(reason)
        stream.enqueue(seed)
      },
      cancel,
    }, { highWaterMark: 0 })
    const response = new Response(body, { headers: { 'Content-Type': 'video/mp4' } })
    const { provider, requests } = fixture([response])
    await expect(provider.fetchRemote('task_1', controller.signal)).rejects.toBe(reason)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(response.body?.locked).toBe(false)
    expect(requests).toHaveLength(1)
  })

  it('cancels video status JSON before reading an oversized body', async () => {
    const { response, cancel } = cancellableResponse([new Uint8Array(65_537)])
    const { provider, requests } = fixture([response])
    await expect(provider.query('task_1', signal)).rejects.toMatchObject(failed)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(requests).toHaveLength(1)
  })

  it.each([
    () => new Response(seed, { status: 206, headers: { 'Content-Type': 'video/mp4' } }),
    () => mediaResponse('text/html'),
    () => mediaResponse('video/mp4', new Uint8Array(0)),
    () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('socket disconnected')) } }), {
      headers: { 'Content-Type': 'video/mp4' },
    }),
  ])('fails incomplete, unsupported, or interrupted downloads without retrying', async (makeResponse) => {
    const { provider, requests } = fixture([makeResponse()])
    await expect(provider.fetchRemote('task_1', signal)).rejects.toMatchObject(failed)
    expect(requests).toHaveLength(1)
  })

  it('only exposes DELETE when enabled and queries separately to confirm the terminal state', async () => {
    expect(typeof fixture([]).provider.cancel).toBe('undefined')
    const { provider, requests } = fixture([new Response(null, { status: 204 }), Response.json({ status: 'completed' })], { remoteCancellation: true })
    expect(typeof provider.cancel).toBe('function')
    await provider.cancel?.('task_1', signal)
    expect(requests).toHaveLength(1)
    await expect(provider.query('task_1', signal)).resolves.toBe('succeeded')
    expect(requests.map(request => [request.method, request.url])).toEqual([
      ['DELETE', `${site}/v1/videos/task_1`], ['GET', `${site}/v1/videos/task_1`],
    ])
  })
})

describe('BeeAPI origin and size configuration', () => {
  it.each(['http://beeapi.example', 'https://beeapi.example/v1', 'https://user@beeapi.example', 'not-an-origin'])('rejects invalid API site configuration: %s', (baseUrl) => {
    expect(() => fixture([], { baseUrl })).toThrow(expect.objectContaining({ code: 'MEDIA_BAD_REQUEST' }))
  })

  it('allows an explicit loopback HTTP API fixture but never an HTTP download origin', async () => {
    const baseUrl = 'http://127.0.0.1:8123'
    const { provider, requests } = fixture([Response.json({ status: 'queued' })], { baseUrl })
    await provider.query('task_1', signal)
    expect(requests[0]?.url).toBe(`${baseUrl}/v1/videos/task_1`)
    expect(() => fixture([], { downloadOrigins: [baseUrl] })).toThrow(expect.objectContaining({ code: 'MEDIA_BAD_REQUEST' }))
  })

  it.each([0, 0.1, Number.MAX_SAFE_INTEGER])('rejects invalid or unrepresentable media byte limits: %d', (maxBytes) => {
    expect(() => fixture([], { maxBytes })).toThrow(expect.objectContaining({ code: 'MEDIA_BAD_REQUEST' }))
  })
})
