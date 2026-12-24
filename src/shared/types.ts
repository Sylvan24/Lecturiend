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
  /** Tell speakers apart. */
  speakers: boolean
  captionMode: CaptionMode
  fontSize: number
  overlay: OverlaySettings
  useMirror: boolean
  onboarded: boolean
  /** Tiers that could not keep up, with the time until which they are avoided. */
  slowUntil: Partial<Record<TierId, number>>
}

export interface GpuInfo {
  name: string
  /** What the inference libraries call it, such as "Vulkan0". */
  device: string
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
  /** Speaker number; 0 = not clear who, missing = not known yet. */
  spk?: number
  /** Several people talk during this caption. */
  mixed?: boolean
  /** What the user changed: 1 words, 2 translation, 4 speaker. */
  edited?: number
}

export type Role = 'teacher' | 'student' | 'other'

/** A voice within one session. */
export interface Speaker {
  id: number
  /** Order of first appearance; used to number voices without a name. */
  no: number
  name: string
  role: Role | null
  /** Set when the voice belongs to an enrolled person. */
  personId: string | null
  /** A sample exists, so the voice can be enrolled. */
  hasSample: boolean
}

/** A voice the user chose to keep, to be recognised in later lectures. */
export interface Person {
  id: string
  name: string
  role: Role | null
  enabled: boolean
  createdAt: number
}

export type AudioConfig = { kind: AudioKind; deviceId: string } | { kind: 'file'; path: string; speed: number }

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
}

export type EngineEvent =
  | { type: 'state'; state: EngineState; detail?: string; code?: ErrorCode }
  | { type: 'live'; caption: LiveCaption | null }
  | { type: 'segment'; segment: Segment }
  | { type: 'level'; rms: number; speech: boolean; elapsedMs: number }
  /** Voice activity changed. */
  | { type: 'speech'; speech: boolean }
  /** How far recognition has got; a new engine can continue from here. */
  | { type: 'progress'; posMs: number; endMs: number; /** Translated as well up to here. */ doneMs: number }
  /** A better sample of a voice, 16 kHz mono. */
  | { type: 'voice'; id: number; pcm: Int16Array }
  /** Two speaker numbers turned out to be the same person. */
  | { type: 'same-voice'; from: number; into: number }
  | { type: 'stats'; stats: EngineStats }
  /** A file is complete. The models stay loaded for another one in the same languages. */
  | { type: 'kept' }
  /** Whether sound is arriving from the device. */
  | { type: 'capture'; ok: boolean }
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
  | 'speakers-failed'
  | 'recording-only'
  | 'recorder-restart'
  | 'cpu-fallback'
  | 'low-vram'
  | 'low-memory'
  | 'was-slow'
  | 'import-failed'
  | 'import-missing'
  | 'import-disk'
  | 'job-failed'
  | 'redo-done'
  | 'redo-empty'
  | 'import-damaged'
  | 'refine-failed'
  | 'recording-stopped'
  | 'not-saved'
  | 'no-translation'
  | 'model-damaged'
  | 'backup-failed'
  | 'action-failed'

/** Where each model runs: the id of a graphics unit, or null for the processor. */
export interface Devices {
  /** Live recognition and speakers. */
  stream: string | null
  refine: string | null
  mt: string | null
}

export interface EngineStart {
  helperPath: string
  llamaServerPath: string
  models: { vad: string; stream: string; refine: string | null; mt: string | null; diar: string | null; voice: string | null; /** Files: takes the words from this model and their times from `refine`. Live: asked where `refine` and `stream` disagree. */ wording?: string | null }
  devices: Devices
  srcLang: string
  tgtLang: string
  terms: GlossaryTerm[]
  /** Live translation while the sentence is still being spoken. */
  liveTranslation: boolean
  /** Too little memory for everything at once: translate when recognition is done. */
  translateLater: boolean
  /** Running on battery: do optional work less often. */
  eco: boolean
  /** The recording is complete, so accuracy and throughput count and not the delay. */
  batch: boolean
  /** The recording to follow. */
  wavPath: string
  startOffsetMs: number
  firstSegmentId: number
  /** Captions an earlier engine recognised but did not finish. */
  unfinished: Segment[]
  voices: { id: number; pcm: Int16Array; enrolled: boolean }[]
}

export type EngineCommand =
  | { type: 'start'; config: EngineStart }
  /** Complete the open sentence once the recording has been read. */
  | { type: 'settle' }
  /** The recording is complete: process the rest, then exit, or say "kept" and wait for the next file. */
  | { type: 'finish' }
  | { type: 'set-terms'; terms: GlossaryTerm[] }
  | { type: 'set-eco'; eco: boolean }

export interface SessionInfo {
  id: string
  title: string
  startedAt: number
  durationMs: number
  srcLang: string
  tgtLang: string
  hasAudio: boolean
  segmentCount: number
  /** Recording up to this point has been transcribed; less than durationMs after an interruption. */
  processedMs: number
  incomplete: boolean
  /** How far a second transcript of this recording has got, or null if none has been begun. */
  redoMs: number | null
  /** There is an earlier transcript to go back to. */
  hasPrevious: boolean
  /** The transcript from before the app noted corrections has been replaced, and is kept. */
  hasOriginal: boolean
  /** Made before the app noted what the user corrects, so a second transcript cannot spare it. */
  oldEdits: boolean
}

/** Sound that is missing from a recording: the device or the computer failed. */
export interface Gap {
  /** Place in the recording. */
  atMs: number
  lostMs: number
}

export interface ModelStatus {
  id: string
  name: string
  role: 'vad' | 'stream' | 'refine' | 'mt' | 'diar' | 'voice'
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
