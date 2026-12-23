import type {
  AudioDevice, CaptionMode, DownloadProgress, EngineEvent, ExportFormat, Glossary, GlossaryTerm,
  HardwareInfo, ModelStatus, Segment, SessionInfo, Settings, TierId
} from './types'

export interface ImportResult {
  kind: 'terms' | 'material'
  name: string
  terms: GlossaryTerm[]
}

export interface RuntimeSnapshot {
  settings: Settings
  version: string
  sessionId: string | null
  overlayVisible: boolean
  look: Look
  /** Tier in use after resolving "auto". */
  tier: TierId
}

export interface Look {
  /** Windows accent colour, #rrggbb. */
  accent: string
  /** The window has a Mica backdrop, so the page must leave its background open. */
  mica: boolean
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
  sessions(query: string): Promise<SessionInfo[]>
  segments(id: string): Promise<Segment[]>
  renameSession(id: string, title: string): Promise<void>
  deleteSession(id: string): Promise<void>
  saveSegment(id: string, s: Segment): Promise<void>
  exportSession(id: string, format: ExportFormat, mode: CaptionMode): Promise<string | null>
  glossaries(): Promise<Glossary[]>
  saveGlossary(g: Glossary): Promise<void>
  deleteGlossary(id: string): Promise<void>
  importTerms(): Promise<ImportResult | null>
  translateTerms(terms: GlossaryTerm[]): Promise<GlossaryTerm[]>
  toggleOverlay(show?: boolean): Promise<boolean>
  openLink(url: string): Promise<void>
  revealFile(path: string): Promise<void>
  checkUpdate(): Promise<UpdateResult>
}

export const API_METHODS = [
  'snapshot', 'setSettings', 'devices', 'hardware', 'chooseDataDir', 'modelStatus', 'downloadModels', 'cancelDownload',
  'removeModel', 'startSession', 'pauseSession', 'resumeSession', 'stopSession', 'sessions', 'segments', 'renameSession',
  'deleteSession', 'saveSegment', 'exportSession', 'glossaries', 'saveGlossary', 'deleteGlossary', 'importTerms',
  'translateTerms', 'toggleOverlay', 'openLink', 'revealFile', 'checkUpdate'
] as const satisfies readonly (keyof Api)[]

export interface PushEvents {
  engine: EngineEvent
  settings: Settings
  download: DownloadProgress
  session: string | null
  overlay: boolean
  look: Look
}
