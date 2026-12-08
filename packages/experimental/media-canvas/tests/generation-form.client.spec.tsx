// @vitest-environment jsdom
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MediaAssetId } from '@deepseek-ai/dsh-media-generation/types'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GenerationForm } from '../src/client/canvas/GenerationForm.tsx'
import { canvasDictionaries } from '../src/client/canvas/locale.ts'
import type { CanvasMediaCatalog } from '../src/client/canvas/requests.ts'

type Props = Parameters<typeof GenerationForm>[0]
const t: Props['t'] = (key, params) => {
  const label = canvasDictionaries.en[key as keyof typeof canvasDictionaries.en] ?? key
  return label.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : name
  })
}
const capabilityDefaults = { sizes: [], formats: [], seconds: [], ratios: [], resolutions: [] }
const catalog: CanvasMediaCatalog = {
  models: [
    { ...capabilityDefaults, id: 'first', model: 'image-basic', operations: ['image.generate'] },
    { ...capabilityDefaults, id: 'studio', model: 'image-studio', name: 'Studio', operations: ['image.generate', 'image.edit'], sizes: ['1024x1024'], formats: ['png'] },
    { ...capabilityDefaults, id: 'motion', model: 'image-motion', operations: ['video.from_image'], seconds: [5], ratios: ['16:9'], resolutions: ['720p'] },
  ],
  defaults: { 'image.generate': 'studio' },
}
const assetId = brandString<MediaAssetId>('d90db8fa-9dd4-4f2e-8ec3-b42984b46153')

function change(label: string | RegExp, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function action(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name })
}

afterEach(cleanup)

describe('media generation form', () => {
  it('starts on the configured model and omits settings reset by changing models', () => {
    const submit = vi.fn<Props['submit']>()
    render(<GenerationForm mode="image" catalog={catalog} sources={[]} submitting={false} submit={submit} t={t} />)
    expect(screen.getByLabelText<HTMLSelectElement>('Model').value).toBe('studio')
    expect(screen.getByLabelText<HTMLSelectElement>('Size').value).toBe('')
    change('Prompt', 'A sea cabin')
    change('Size', '1024x1024')
    fireEvent.click(action('Generate image'))
    expect(submit).toHaveBeenLastCalledWith({ operation: 'image.generate', modelConfigId: 'studio', prompt: 'A sea cabin', options: { size: '1024x1024' } })
    change('Model', 'first')
    expect(screen.queryByLabelText('Size')).toBeNull()
    fireEvent.click(action('Generate image'))
    expect(submit).toHaveBeenLastCalledWith({ operation: 'image.generate', modelConfigId: 'first', prompt: 'A sea cabin' })
  })

  it('uses an authorized workspace source or a pasted asset ID for image-to-video', () => {
    const submit = vi.fn<Props['submit']>()
    render(<GenerationForm mode="video" catalog={catalog} sources={[{ id: assetId, label: 'Sea cabin' }]} submitting={false} submit={submit} t={t} />)
    expect(screen.getByLabelText<HTMLSelectElement>('Operation').value).toBe('video.from_image')
    change('Prompt', 'Slow camera pan')
    expect(action('Generate video').disabled).toBe(true)
    change('Source image', assetId)
    change('Duration', '5')
    fireEvent.click(action('Generate video'))
    expect(submit).toHaveBeenLastCalledWith({ operation: 'video.from_image', modelConfigId: 'motion', input: assetId, prompt: 'Slow camera pan', options: { seconds: 5 } })
    change('Source image', 'manual')
    change(/^Image asset ID/, 'invalid')
    expect(action('Generate video').disabled).toBe(true)
    change(/^Image asset ID/, assetId)
    fireEvent.click(action('Generate video'))
    expect(submit).toHaveBeenCalledTimes(2)
    expect(submit).toHaveBeenLastCalledWith({ operation: 'video.from_image', modelConfigId: 'motion', input: assetId, prompt: 'Slow camera pan', options: { seconds: 5 } })
  })
})
