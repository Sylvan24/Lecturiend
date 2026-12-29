export type AppUpdateState =
  | 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error'
  /** A newer version exists but contains no signed description. It has to be downloaded manually. */
  | 'manual'

export type AppUpdateError = 'network' | 'signature' | 'manifest' | 'checksum' | 'disk-full' | 'not-installed' | 'failed'

/** Update of the application itself. The engine is updated separately, see engine.ts. */
export interface AppUpdate {
  state: AppUpdateState
  version?: string
  size?: number
  notes?: { zh: string; en: string }
  /** Downloaded share, 0 to 1. A cancelled or interrupted download continues from here. */
  progress?: number
  error?: AppUpdateError
}
