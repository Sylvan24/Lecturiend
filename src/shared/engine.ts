/**
 * Version of the interface between the application and the engine bundle. It covers the protocol of
 * lecturiend-translate, the arguments and endpoints of llama-server, and the layout of the bundle. Any incompatible
 * change increments it.
 */
export const ENGINE_API = 1

export type EngineUpdateState = 'idle' | 'checking' | 'latest' | 'available' | 'incompatible' | 'downloading' | 'verifying' | 'ready' | 'error'

export type EngineError =
  | 'network' | 'signature' | 'manifest' | 'checksum' | 'content' | 'disk-full' | 'self-test' | 'cancelled' | 'failed'

export interface EngineUpdate {
  state: EngineUpdateState
  version?: string
  size?: number
  notes?: { zh: string; en: string }
  /** Downloaded share, 0 to 1. */
  progress?: number
  error?: EngineError
  /** This version has been replaced before because it did not work on this computer. */
  failedBefore?: boolean
}

export interface EngineStatus {
  version: string
  source: 'bundled' | 'external'
  /** A trusted key is part of this build. Without one, no engine can be downloaded. */
  updatable: boolean
  /** The version that a rollback would activate, or null if the bundled engine is in use. */
  rollback: { version: string; source: 'bundled' | 'external' } | null
  update: EngineUpdate
}
