/** Host-facing model catalog and request-header metadata. */

import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/** Provider configuration available to a Host media consumer. */
export interface ProviderMediaConnection {
  /** Configured provider route ID. */
  readonly provider: string
  /** Eligible configured endpoint or fixed catalog default. */
  readonly baseURL: string
  /** Explicit API-key reference for this route. */
  readonly credentialRef: CredentialRef
}

/** An explicit image or video model row with a media connection. */
export interface ProviderMediaModel extends ProviderMediaConnection {
  /** Model ID sent to the provider. */
  readonly model: string
  /** Configured display label, defaulting to the model ID. */
  readonly name: string
  /** Configured generation modality. */
  readonly type: 'image' | 'video'
}

/** Read media routing metadata from the current provider configuration. */
export interface ProviderModelCatalog {
  /**
   * Read explicitly typed image and video models whose routes have media connections.
   * @returns The current rows in configured provider and model order.
   */
  listMediaModels(): readonly ProviderMediaModel[]
  /**
   * Read current connections, including routes whose media rows were removed or retyped.
   * @returns Configured routes with an eligible endpoint and explicit credential reference, in provider order.
   */
  listMediaConnections(): readonly ProviderMediaConnection[]
}

/** Model-hidden routing metadata from the exact prepared adapter call. */
export interface PiAiRequestHeaderContext extends Readonly<Pick<GenerateOptions<string>,
  'provider' | 'model' | 'sessionId' | 'purpose'>> {
  /** Resolved endpoint of the model selected for this call. */
  readonly baseURL: string
}
