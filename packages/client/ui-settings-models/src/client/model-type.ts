/** Model categories accepted by the pi-ai model settings schema. */

/** User-selectable categories in display order. */
export const MODEL_TYPES = ['llm', 'image', 'embedding', 'video'] as const

/** One category on an explicit pi-ai model row. */
export type ModelType = typeof MODEL_TYPES[number]

/**
 * Read a model category from a draft or select control.
 * @param value - optional row field or native select value.
 * @returns the selected category, defaulting to LLM for rows without one.
 */
export function modelTypeOf(value: unknown): ModelType {
  return MODEL_TYPES.find(type => type === value) ?? 'llm'
}

/**
 * Whether a provider endpoint can serve its image and video models.
 * @param value - effective provider base URL after applying the draft.
 * @returns whether the media catalog can use the base URL.
 */
export function supportsMediaBaseURL(value: string | undefined): boolean {
  if (value === undefined || value !== value.trim() || !/^https?:\/\/[^/?#\\@{}\s\p{Cc}]+(?:\/(?:v1\/?)?)?$/iu.test(value)) return false
  const url = URL.parse(value)
  return url !== null && (url.protocol === 'https:'
    || (url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '[::1]')))
}
