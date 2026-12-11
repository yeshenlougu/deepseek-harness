/** Conversation text gestures and plugin-owned action surfaces. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  TextInteractionGesture, TextInteractionSurface, TextInteractionTrigger,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

export type { TextInteractionGesture, TextInteractionSurface, TextInteractionTrigger }

/** Scoped gesture offered to one registered plugin. */
export interface TextInteractionRequest extends TextInteractionGesture {
  readonly sessionId: SessionId
  /** Select this plugin's keyed surface for the current gesture. */
  readonly open: () => void
}

/** One consumer whose ID also names its keyed Slot renderer. */
export interface TextInteractionDefinition {
  readonly id: string
  readonly onInteraction: (request: TextInteractionRequest) => void
}
