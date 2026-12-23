export type Theme = 'system' | 'light' | 'dark'
export type UiLang = 'zh' | 'en'
export type AudioKind = 'mic' | 'loopback'
export type TierId = 'quality' | 'balanced' | 'light' | 'cpu'
export type CaptionMode = 'both' | 'target' | 'source'

export interface AudioDevice {
  kind: AudioKind
  id: string
  name: string
  isDefault: boolean
}

export interface OverlaySettings {
  mode: CaptionMode
  fontSize: number
  opacity: number
  lines: number
  clickThrough: boolean
  textColor: string
  bounds: { x: number; y: number; width: number; height: number } | null
}

export interface Settings {
  uiLang: UiLang
  theme: Theme
  /** Refracting glass panels. */
  glass: boolean
  /** Folder that holds models, recordings and the transcript database. */
  dataDir: string
  audioKind: AudioKind
  /** Empty string means "follow the Windows default device". */
  micId: string
  loopbackId: string
  srcLang: string
  tgtLang: string
  tier: 'auto' | TierId
  recordAudio: boolean
  captionMode: CaptionMode
  fontSize: number
  overlay: OverlaySettings
  useMirror: boolean
  onboarded: boolean
}

export interface GpuInfo {
  name: string
  uuid: string | null
  memoryTotal: number
  memoryFree: number
  integrated: boolean
}

export interface HardwareInfo {
  /** The native speech library could be loaded. */
  native: boolean
  cpu: string
  cores: number
  ramTotal: number
  gpus: GpuInfo[]
  recommended: TierId
}

export interface GlossaryTerm {
  src: string
  tgt: string
}

export interface Glossary {
  id: string
  name: string
  enabled: boolean
  builtin: boolean
  terms: GlossaryTerm[]
}

/** One finished caption. Times are milliseconds from the start of the session. */
export interface Segment {
  id: number
  t0: number
  t1: number
  src: string
  tgt: string
  /** False while refinement or translation is still running. */
  done: boolean
}

export interface LiveCaption {
  /** Segment id this live text will become. */
  id: number
  t0: number
  src: string
  /** Part of the live translation that will not change until the sentence ends. */
  tgtStable: string
  tgtTentative: string
}

export type EngineState = 'idle' | 'loading' | 'running' | 'paused' | 'stopping' | 'error'

export interface EngineStats {
  /** Milliseconds between audio arriving and being decoded. */
  asrLagMs: number
  /** Median time from the end of a sentence to its finished translation. */
  finalLatencyMs: number
  queue: number
  droppedFrames: number
}

export type EngineEvent =
  | { type: 'state'; state: EngineState; detail?: string; code?: ErrorCode }
  | { type: 'live'; caption: LiveCaption | null }
  | { type: 'segment'; segment: Segment }
  | { type: 'level'; rms: number; speech: boolean; elapsedMs: number }
  | { type: 'stats'; stats: EngineStats }
  | { type: 'notice'; code: ErrorCode; detail?: string }

export type ErrorCode =
  | 'device-lost'
  | 'device-open'
  | 'model-missing'
  | 'model-load'
  | 'translator-start'
  | 'translator-restart'
  | 'engine-crash'
  | 'slow-hardware'
  | 'disk-write'
  | 'silent-input'

export interface EngineStart {
  helperPath: string
  llamaServerPath: string
  models: { vad: string; stream: string; refine: string | null; mt: string | null }
  gpuUuid: string | null
  audio: { kind: AudioKind; deviceId: string } | { kind: 'file'; path: string; speed: number }
  srcLang: string
  tgtLang: string
  terms: GlossaryTerm[]
  /** Live translation while the sentence is still being spoken. */
  liveTranslation: boolean
  wavPath: string | null
  startOffsetMs: number
  firstSegmentId: number
}

export type EngineCommand =
  | { type: 'start'; config: EngineStart }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' }
  | { type: 'set-audio'; audio: EngineStart['audio'] }
  | { type: 'set-terms'; terms: GlossaryTerm[] }
  | { type: 'shutdown' }

export interface SessionInfo {
  id: string
  title: string
  startedAt: number
  durationMs: number
  srcLang: string
  tgtLang: string
  hasAudio: boolean
  segmentCount: number
}

export interface ModelStatus {
  id: string
  name: string
  role: 'vad' | 'stream' | 'refine' | 'mt'
  bytes: number
  installed: boolean
  license: string
  source: string
  usedBy: TierId[]
}

export interface DownloadProgress {
  modelId: string
  name: string
  received: number
  total: number
  bytesPerSecond: number
  overallReceived: number
  overallTotal: number
  phase: 'downloading' | 'verifying' | 'done' | 'error' | 'cancelled'
  error?: string
}

export type ExportFormat = 'srt' | 'vtt' | 'txt' | 'md' | 'csv' | 'docx' | 'json'
