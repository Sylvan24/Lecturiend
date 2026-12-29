import type {
  AudioDevice, CaptionMode, DownloadProgress, EngineEvent, EngineState, ExportFormat, Gap, Glossary, GlossaryTerm, TermPackStatus,
  HardwareInfo, InputStatus, ModelStatus, Person, Segment, SessionInfo, Settings, Speaker, TierId
} from './types'
import type { Acceleration } from './acceleration'
import type { CudaStatus } from './cuda'
import type { EngineStatus } from './engine'
import type { PowerReading } from './power'
import type { RuntimeProfile } from './runtime'
import type { AppUpdate } from './update'

export interface ImportResult {
  kind: 'terms' | 'material'
  name: string
  terms: GlossaryTerm[]
  /** Reason why the file could not be read. */
  problem?: 'encrypted' | 'too-large' | 'old-format'
}

export interface RuntimeSnapshot {
  settings: Settings
  version: string
  sessionId: string | null
  overlayVisible: boolean
  look: Look
  /** Active tier after resolving "auto". */
  tier: TierId
  /** Session state for pages opened during a lecture, such as after a reload or for the floating captions. */
  engine: EngineState
  elapsedMs: number
  capturing: boolean
  input: InputStatus | null
  engineInUse: EngineStatus
  cuda: CudaStatus
  update: AppUpdate
  /** Hardware in use by the loaded models, or null without an engine. */
  acceleration: Acceleration | null
  power: PowerReading | null
  completion: Completion | null
}

export interface Look {
  /** Windows accent color, #rrggbb. */
  accent: string
  /** The window uses a Mica backdrop, so the page background must be transparent. */
  mica: boolean
  /** Battery power: autonomous animations are disabled, which saves about 1.7 W while captions are running. */
  calm: boolean
}

/** All operations available to renderers. Method names double as IPC channel names. */
export interface Api {
  snapshot(): Promise<RuntimeSnapshot>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  devices(): Promise<AudioDevice[]>
  hardware(): Promise<HardwareInfo>
  /** Configuration derived from the hardware of this computer. */
  runtimeProfile(): Promise<RuntimeProfile>
  /** Discards it, examines the computer and measures again. */
  renewProfile(): Promise<RuntimeProfile>
  chooseDataDir(): Promise<Settings | null>
  modelStatus(): Promise<ModelStatus[]>
  downloadModels(tier: TierId): Promise<boolean>
  cancelDownload(): Promise<void>
  removeModel(id: string): Promise<void>
  startSession(title: string): Promise<string | null>
  pauseSession(): Promise<void>
  resumeSession(): Promise<void>
  stopSession(): Promise<void>
  /** Stops now and completes the transcript later from the recording. */
  deferSession(): Promise<void>
  /** Transcribes the remainder of an interrupted session, now or when its turn comes. */
  completeSession(id: string): Promise<void>
  /** Transcribes media files; opens the file dialog if no paths are given. */
  importMedia(paths: string[] | null): Promise<void>
  sessions(query: string): Promise<SessionInfo[]>
  segments(id: string): Promise<Segment[]>
  renameSession(id: string, title: string): Promise<void>
  deleteSession(id: string): Promise<void>
  /** Saves a user edit of the displayed caption (`seen`). Returns the saved caption, or null if it no longer exists. */
  editSegment(id: string, segment: number, change: Partial<Pick<Segment, 'src' | 'tgt' | 'spk'>>, seen: Pick<Segment, 't0'>): Promise<Segment | null>
  /** Gaps in the recording. */
  gaps(id: string): Promise<Gap[]>
  /** Restores the transcript from before edits were tracked. */
  restoreOriginal(id: string): Promise<void>
  /** Transcribes a finished recording again with the most accurate method while preserving user edits. */
  redoSession(id: string): Promise<void>
  /** Discards an inactive second transcription. */
  cancelRedo(id: string): Promise<void>
  /** Switches between the current and the previous transcript. */
  swapPrevious(id: string): Promise<void>
  speakers(id: string): Promise<Speaker[]>
  saveSpeaker(id: string, s: Pick<Speaker, 'id' | 'name' | 'role'>): Promise<Speaker[]>
  mergeSpeakers(id: string, from: number, into: number): Promise<Speaker[]>
  /** Enrolls this voice for recognition in later sessions. */
  enrolSpeaker(id: string, speaker: number): Promise<Person | null>
  people(): Promise<Person[]>
  savePerson(p: Pick<Person, 'id' | 'name' | 'role' | 'enabled'>): Promise<void>
  deletePerson(id: string): Promise<void>
  exportSession(id: string, format: ExportFormat, mode: CaptionMode): Promise<string | null>
  glossaries(): Promise<Glossary[]>
  saveGlossary(g: Glossary): Promise<void>
  deleteGlossary(id: string): Promise<void>
  termPacks(): Promise<TermPackStatus[]>
  /** Downloads a term list from its publisher and activates it. */
  downloadPack(id: string): Promise<void>
  enablePack(id: string, enabled: boolean): Promise<void>
  removePack(id: string): Promise<void>
  importTerms(): Promise<ImportResult | null>
  translateTerms(terms: GlossaryTerm[]): Promise<GlossaryTerm[]>
  toggleOverlay(show?: boolean): Promise<boolean>
  openLink(url: string): Promise<void>
  revealFile(path: string): Promise<void>
  openLogs(): Promise<void>
  openLicenses(): Promise<void>
  checkUpdate(): Promise<void>
  /** Downloads and verifies the version found by the last check. */
  downloadUpdate(): Promise<void>
  cancelUpdate(): Promise<void>
  /** Starts the verified installer and quits. Returns false during a session. */
  installUpdate(): Promise<boolean>
  checkEngine(): Promise<void>
  /** Downloads and verifies the engine found by the last check. */
  installEngine(): Promise<void>
  cancelEngine(): Promise<void>
  /** Restarts the application, which activates the installed engine. Returns false during a session. */
  applyEngine(): Promise<boolean>
  /** Returns to the preceding engine. Returns false during a session. */
  rollbackEngine(): Promise<boolean>
  /** Looks for the CUDA component of the engine in use. */
  checkCuda(): Promise<void>
  installCuda(): Promise<void>
  cancelCuda(): Promise<void>
  /** Tests a component that was turned off after failures and uses it again. Returns false if it does not work. */
  retryCuda(): Promise<boolean>
  /** Returns false during a session. */
  removeCuda(): Promise<boolean>
}

export const API_METHODS = [
  'snapshot', 'setSettings', 'devices', 'hardware', 'runtimeProfile', 'renewProfile', 'chooseDataDir', 'modelStatus', 'downloadModels', 'cancelDownload',
  'removeModel', 'startSession', 'pauseSession', 'resumeSession', 'stopSession', 'deferSession', 'completeSession', 'importMedia', 'sessions', 'segments', 'renameSession',
  'deleteSession', 'editSegment', 'redoSession', 'cancelRedo', 'swapPrevious', 'speakers', 'saveSpeaker', 'mergeSpeakers', 'enrolSpeaker', 'people', 'savePerson',
  'deletePerson', 'exportSession', 'glossaries', 'saveGlossary', 'deleteGlossary', 'termPacks', 'downloadPack', 'enablePack', 'removePack', 'importTerms',
  'translateTerms', 'toggleOverlay', 'openLink', 'revealFile', 'openLogs', 'openLicenses', 'gaps', 'restoreOriginal', 'checkUpdate', 'downloadUpdate', 'cancelUpdate', 'installUpdate',
  'checkEngine', 'installEngine', 'cancelEngine', 'applyEngine', 'rollbackEngine', 'checkCuda', 'installCuda', 'cancelCuda', 'retryCuda', 'removeCuda'
] as const satisfies readonly (keyof Api)[]

/** Recordings being transcribed. */
export interface Completion {
  /** The active one, or empty. */
  id: string
  /** Second transcription of an existing session. */
  redo: boolean
  posMs: number
  endMs: number
  /** Audio is still being extracted from the media file. */
  reading: boolean
  /** Sessions waiting in the queue. */
  queue: string[]
}

export interface PushEvents {
  engine: EngineEvent
  settings: Settings
  download: DownloadProgress
  session: string | null
  speakers: { id: string; speakers: Speaker[] }
  completion: Completion | null
  overlay: boolean
  look: Look
  /** Download of a term list, from 0 to 1. */
  pack: { id: string; done: number }
  engines: EngineStatus
  cuda: CudaStatus
  update: AppUpdate
  acceleration: Acceleration | null
  /** Present power consumption, or null while it is not measured. */
  power: PowerReading | null
}
