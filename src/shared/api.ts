import type {
  AudioDevice, CaptionMode, DownloadProgress, EngineEvent, EngineState, ExportFormat, Gap, Glossary, GlossaryTerm,
  HardwareInfo, ModelStatus, Person, Segment, SessionInfo, Settings, Speaker, TierId
} from './types'

export interface ImportResult {
  kind: 'terms' | 'material'
  name: string
  terms: GlossaryTerm[]
  /** Why the file could not be read. */
  problem?: 'encrypted' | 'too-large' | 'old-format'
}

export interface RuntimeSnapshot {
  settings: Settings
  version: string
  sessionId: string | null
  overlayVisible: boolean
  look: Look
  /** Tier in use after resolving "auto". */
  tier: TierId
  /** A page can be opened in the middle of a lecture: after a failure, or the floating captions. */
  engine: EngineState
  elapsedMs: number
  capturing: boolean
  completion: Completion | null
}

export interface Look {
  /** Windows accent colour, #rrggbb. */
  accent: string
  /** The window has a Mica backdrop, so the page must leave its background open. */
  mica: boolean
  /** On battery: nothing moves by itself, which saves about 1.7 W while captions run. */
  calm: boolean
}

export interface UpdateResult {
  status: 'latest' | 'available' | 'error'
  version?: string
}

/** Everything the UI may ask of the main process. Names double as IPC channels. */
export interface Api {
  snapshot(): Promise<RuntimeSnapshot>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  devices(): Promise<AudioDevice[]>
  hardware(): Promise<HardwareInfo>
  chooseDataDir(): Promise<Settings | null>
  modelStatus(): Promise<ModelStatus[]>
  downloadModels(tier: TierId): Promise<boolean>
  cancelDownload(): Promise<void>
  removeModel(id: string): Promise<void>
  startSession(title: string): Promise<string | null>
  pauseSession(): Promise<void>
  resumeSession(): Promise<void>
  stopSession(): Promise<void>
  /** Stop now and complete the transcript later from the recording. */
  deferSession(): Promise<void>
  /** Transcribe the rest of an interrupted session, now or when its turn comes. */
  completeSession(id: string): Promise<void>
  /** Transcribe media files; without paths the user picks them. */
  importMedia(paths: string[] | null): Promise<void>
  sessions(query: string): Promise<SessionInfo[]>
  segments(id: string): Promise<Segment[]>
  renameSession(id: string, title: string): Promise<void>
  deleteSession(id: string): Promise<void>
  /** A correction by the user of the caption that was on screen (`seen`); returns it as it is saved now, or null if it is no longer there. */
  editSegment(id: string, segment: number, change: Partial<Pick<Segment, 'src' | 'tgt' | 'spk'>>, seen: Pick<Segment, 't0'>): Promise<Segment | null>
  /** Where sound is missing from the recording. */
  gaps(id: string): Promise<Gap[]>
  /** Bring back the transcript from before the app noted corrections. */
  restoreOriginal(id: string): Promise<void>
  /** Transcribe a finished recording again with the most accurate method, keeping what the user corrected. */
  redoSession(id: string): Promise<void>
  /** Give up a second transcript that is not running. */
  cancelRedo(id: string): Promise<void>
  /** Go back to the transcript before the last one, or forward again. */
  swapPrevious(id: string): Promise<void>
  speakers(id: string): Promise<Speaker[]>
  saveSpeaker(id: string, s: Pick<Speaker, 'id' | 'name' | 'role'>): Promise<Speaker[]>
  mergeSpeakers(id: string, from: number, into: number): Promise<Speaker[]>
  /** Keep this voice so later sessions recognise it. */
  enrolSpeaker(id: string, speaker: number): Promise<Person | null>
  people(): Promise<Person[]>
  savePerson(p: Pick<Person, 'id' | 'name' | 'role' | 'enabled'>): Promise<void>
  deletePerson(id: string): Promise<void>
  exportSession(id: string, format: ExportFormat, mode: CaptionMode): Promise<string | null>
  glossaries(): Promise<Glossary[]>
  saveGlossary(g: Glossary): Promise<void>
  deleteGlossary(id: string): Promise<void>
  importTerms(): Promise<ImportResult | null>
  translateTerms(terms: GlossaryTerm[]): Promise<GlossaryTerm[]>
  toggleOverlay(show?: boolean): Promise<boolean>
  openLink(url: string): Promise<void>
  revealFile(path: string): Promise<void>
  openLogs(): Promise<void>
  openLicenses(): Promise<void>
  checkUpdate(): Promise<UpdateResult>
}

export const API_METHODS = [
  'snapshot', 'setSettings', 'devices', 'hardware', 'chooseDataDir', 'modelStatus', 'downloadModels', 'cancelDownload',
  'removeModel', 'startSession', 'pauseSession', 'resumeSession', 'stopSession', 'deferSession', 'completeSession', 'importMedia', 'sessions', 'segments', 'renameSession',
  'deleteSession', 'editSegment', 'redoSession', 'cancelRedo', 'swapPrevious', 'speakers', 'saveSpeaker', 'mergeSpeakers', 'enrolSpeaker', 'people', 'savePerson',
  'deletePerson', 'exportSession', 'glossaries', 'saveGlossary', 'deleteGlossary', 'importTerms',
  'translateTerms', 'toggleOverlay', 'openLink', 'revealFile', 'openLogs', 'openLicenses', 'gaps', 'restoreOriginal', 'checkUpdate'
] as const satisfies readonly (keyof Api)[]

/** Recordings that are being transcribed. */
export interface Completion {
  /** The current one, or empty. */
  id: string
  /** It is transcribed for the second time. */
  redo: boolean
  posMs: number
  endMs: number
  /** The sound is still being copied out of the media file. */
  reading: boolean
  /** Sessions that follow. */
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
}
