import type { Placement } from './acceleration'
import type { CudaLibraries } from './cuda'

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
  /** Glass panels with refraction. */
  glass: boolean
  /** Folder that contains models, recordings and the transcript database. */
  dataDir: string
  audioKind: AudioKind
  /** An empty string selects the Windows default device. */
  micId: string
  loopbackId: string
  srcLang: string
  tgtLang: string
  tier: 'auto' | TierId
  recordAudio: boolean
  /** Enables speaker tracking. */
  speakers: boolean
  captionMode: CaptionMode
  fontSize: number
  overlay: OverlaySettings
  useMirror: boolean
  onboarded: boolean
  /** Displays the present power consumption. */
  power: boolean
  /** Checks for updates of the application and the engine when the application starts. */
  updateChecks: boolean
  /** Downloads an update found by this check. Its installation always requires a confirmation. */
  appDownloads: boolean
  engineDownloads: boolean
  /** Tiers that could not keep up, with the time until which they are avoided. */
  slowUntil: Partial<Record<TierId, number>>
}

export interface GpuInfo {
  name: string
  /** Identity of the physical card: its UUID or, if unknown, its PCI address. The same for all interfaces. */
  id: string
  /** PCI address, which identifies the card across libraries. */
  pci: string | null
  /** Interfaces through which the speech library can use the card, with its device name there, such as "Vulkan0". */
  interfaces: { backend: Backend; device: string }[]
  memoryTotal: number
  memoryFree: number
  integrated: boolean
}

export interface HardwareInfo {
  /** The native speech library was loaded successfully. */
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
  /** Used for translation only. Thousands of unspoken terms would reduce the accuracy of speech recognition. */
  quiet?: true
}

export interface TermPackStatus {
  id: string
  /** Number of terms, or 0 if the list has not been downloaded. */
  terms: number
  enabled: boolean
}

export interface Glossary {
  id: string
  name: string
  enabled: boolean
  builtin: boolean
  terms: GlossaryTerm[]
}

/** A finished caption. Times are in milliseconds from the start of the session. */
export interface Segment {
  id: number
  t0: number
  t1: number
  src: string
  tgt: string
  /** False while refinement or translation is still in progress. */
  done: boolean
  /** Speaker number; 0 = could not be identified, undefined = not determined yet. */
  spk?: number
  /** Several people speak during this caption. */
  mixed?: boolean
  /** User edits: 1 = text, 2 = translation, 4 = speaker. */
  edited?: number
}

export type Role = 'teacher' | 'student' | 'other'

/** A voice within one session. */
export interface Speaker {
  id: number
  /** Order of first appearance; used to number unnamed speakers. */
  no: number
  name: string
  role: Role | null
  /** Set if the voice belongs to an enrolled person. */
  personId: string | null
  /** A sample exists, so the voice can be enrolled. */
  hasSample: boolean
}

/** A voice enrolled by the user for recognition in later sessions. */
export interface Person {
  id: string
  name: string
  role: Role | null
  enabled: boolean
  createdAt: number
}

export type AudioConfig = { kind: AudioKind; deviceId: string } | { kind: 'file'; path: string; speed: number }

export interface LiveCaption {
  /** ID of the segment this live text will become. */
  id: number
  t0: number
  src: string
  /** Stable part of the live translation, which does not change until the sentence ends. */
  tgtStable: string
  tgtTentative: string
}

export type EngineState = 'idle' | 'loading' | 'running' | 'paused' | 'stopping' | 'error'

export interface EngineStats {
  /** Delay between the arrival of audio and its recognition, in milliseconds. */
  asrLagMs: number
  /** Median time from the end of a sentence to its final translation. */
  finalLatencyMs: number
  queue: number
}

export type InputQuality = 'ok' | 'silent' | 'clipping'

/** Condition of the audio input during a session. */
export interface InputStatus {
  /** Name of the device in use, or empty if unknown. */
  device: string
  /** The Windows default device replaces the selected one. */
  fallback: boolean
  quality: InputQuality
  /** Audio missing from this recording so far. */
  lostMs: number
}

export type EngineEvent =
  | { type: 'input'; input: InputStatus }
  | { type: 'state'; state: EngineState; detail?: string; code?: ErrorCode }
  | { type: 'live'; caption: LiveCaption | null }
  | { type: 'segment'; segment: Segment }
  | { type: 'level'; rms: number; speech: boolean; elapsedMs: number }
  /** Voice activity changed. */
  | { type: 'speech'; speech: boolean }
  /** Position reached by recognition, from which a new engine can resume. */
  | { type: 'progress'; posMs: number; endMs: number; /** Position up to which captions have also been translated. */ doneMs: number }
  /** A better voice sample, 16 kHz mono. */
  | { type: 'voice'; id: number; pcm: Int16Array }
  /** Two speaker numbers were identified as the same person. */
  | { type: 'same-voice'; from: number; into: number }
  | { type: 'stats'; stats: EngineStats }
  /** The models are loaded, or the translator was started again. */
  | { type: 'placement'; placement: Placement }
  /** A file is complete. The models remain loaded for another one in the same languages. */
  | { type: 'kept' }
  /** Whether audio is arriving from the device. */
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
  | 'cuda-fallback'
  | 'low-vram'
  | 'low-memory'
  | 'record-first'
  | 'device-denied'
  | 'device-busy'
  | 'engine-rollback'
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

/** Interface through which the models use a graphics card. */
export type Backend = 'cuda' | 'vulkan'

/** A physical graphics card and the interface to use. One card is listed once per interface, always with the same ID. */
export interface Device {
  card: string
  backend: Backend
}

/** Execution device per model, or null for the processor. */
export interface Devices {
  /** Streaming recognition and speaker tracking. */
  stream: Device | null
  refine: Device | null
  mt: Device | null
}

/** Processor threads of the models. On a graphics card, only `GPU_HOST_THREADS` are used. */
export interface Threads {
  /** Live recognition. */
  stream: number
  /** Second pass and recognition of files. */
  refine: number
  /** Translation: writing one token at a time, which is limited by memory bandwidth. */
  write: number
  /** Translation: reading the text, which is limited by computing speed. */
  read: number
  speakers: number
}

export interface EngineStart {
  helperPath: string
  threads: Threads
  llamaServerPath: string
  models: { vad: string; stream: string; refine: string | null; mt: string | null; diar: string | null; voice: string | null; /** Files: supplies the words, aligned to the timestamps of `refine`. Live: consulted where `refine` and `stream` disagree. */ wording?: string | null }
  devices: Devices
  /** Libraries for CUDA, or null if no model uses it. The one for speech recognition is loaded by the engine process itself. */
  cuda: CudaLibraries | null
  srcLang: string
  tgtLang: string
  terms: GlossaryTerm[]
  /** Translates sentences while they are still being spoken. */
  liveTranslation: boolean
  /** Insufficient memory for all models at once: translate after recognition. */
  translateLater: boolean
  /** Battery power: reduce optional work. */
  eco: boolean
  /** The recording is complete: optimize for accuracy and throughput instead of latency. */
  batch: boolean
  /** The recording to follow. */
  wavPath: string
  startOffsetMs: number
  firstSegmentId: number
  /** Captions recognized but not finished by an earlier engine. */
  unfinished: Segment[]
  voices: { id: number; pcm: Int16Array; enrolled: boolean }[]
}

export type EngineCommand =
  | { type: 'start'; config: EngineStart }
  /** Completes the open sentence once the recording has been read. */
  | { type: 'settle' }
  /** The recording is complete: process the remainder, then exit, or report "kept" and wait for the next file. */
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
  /** Position up to which the recording has been transcribed; less than durationMs after an interruption. */
  processedMs: number
  incomplete: boolean
  /** Progress of a second transcription, or null if none exists. */
  redoMs: number | null
  /** A previous transcript is available. */
  hasPrevious: boolean
  /** The transcript from before edits were tracked has been replaced and archived. */
  hasOriginal: boolean
  /** Created before edits were tracked, so a second transcription cannot preserve them automatically. */
  oldEdits: boolean
}

/** Missing audio in a recording, caused by a failure of the device or the computer. */
export interface Gap {
  /** Position in the recording. */
  atMs: number
  lostMs: number
}

export interface ModelStatus {
  id: string
  name: string
  role: 'vad' | 'stream' | 'refine' | 'mt' | 'diar' | 'voice'
  bytes: number
  installed: boolean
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
