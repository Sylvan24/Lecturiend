import { useSyncExternalStore } from 'react'
import type { Acceleration } from '../../shared/acceleration'
import type { CudaStatus } from '../../shared/cuda'
import type { Api, Completion, Look, PushEvents } from '../../shared/api'
import type { EngineStatus } from '../../shared/engine'
import type { PowerReading } from '../../shared/power'
import type { AppUpdate } from '../../shared/update'
import type { DownloadProgress, EngineState, EngineStats, ErrorCode, InputStatus, LiveCaption, Segment, Settings, Speaker, TierId } from '../../shared/types'
import { translator, type T } from './i18n'

declare global {
  interface Window {
    api: Api & { on<K extends keyof PushEvents>(c: K, fn: (d: PushEvents[K]) => void): () => void; pathOf(file: File): string }
  }
}
export const api = window.api

export interface UiState {
  /** Progress of running term list downloads, from 0 to 1. */
  packLoads: Record<string, number>
  settings: Settings
  version: string
  tier: TierId
  sessionId: string | null
  overlay: boolean
  /** Battery power: animations are disabled. */
  calm: boolean
  engine: EngineState
  /** Audio is arriving from the device. */
  capturing: boolean
  input: InputStatus | null
  /** The selected audio device is in use again after it had been replaced. */
  restored: boolean
  power: PowerReading | null
  engineInUse: EngineStatus
  cuda: CudaStatus
  update: AppUpdate
  acceleration: Acceleration | null
  segments: Segment[]
  speakers: Speaker[]
  /** Files and interrupted sessions that are transcribed in the background. */
  completion: Completion | null
  live: LiveCaption | null
  elapsedMs: number
  speech: boolean
  /** Recorded audio that has not been transcribed yet, in ms. */
  backlog: number
  stats: EngineStats | null
  notice: { code: ErrorCode; detail?: string; sticky: boolean } | null
  download: DownloadProgress | null
}

let state: UiState | null = null
const subs = new Set<() => void>()
/** The audio level changes 12 times per second. The meter reads it directly, so it never re-renders the application. */
export const level = { rms: 0 }

export function patch(p: Partial<UiState>): void {
  if (!state) return
  state = { ...state, ...p }
  subs.forEach((f) => f())
}

export function useStore<R>(pick: (s: UiState) => R): R {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => pick(state!)
  )
}

function applyLook(l: Look): void {
  document.documentElement.style.setProperty('--system-accent', l.accent)
  document.documentElement.classList.toggle('mica', l.mica)
  document.documentElement.classList.toggle('calm', l.calm)
  if (state && state.calm !== l.calm) patch({ calm: l.calm })
}

export const useT = (): T => translator(useStore((s) => s.settings.uiLang))
export const getState = (): UiState => state!

/** Notices that must not be replaced by transient messages. */
const GRAVE: ErrorCode[] = ['recording-only', 'recording-stopped', 'not-saved']
const STICKY = /^(import|redo|job|model-damaged|no-translation|backup)/

let noticeTimer: ReturnType<typeof setTimeout> | undefined
export function notify(code: ErrorCode | null, detail?: string, sticky = false): void {
  const { notice } = getState()
  if (code && notice && GRAVE.includes(notice.code) && !GRAVE.includes(code)) return
  clearTimeout(noticeTimer)
  // Several files may fail for the same reason in sequence; list all of them.
  if (code && detail && notice?.code === code && notice.detail && /^(import|redo|job)/.test(code) && !notice.detail.split('、').includes(detail)) detail = `${notice.detail}、${detail}`
  patch({ notice: code ? { code, detail, sticky } : null })
  if (code && !sticky) noticeTimer = setTimeout(() => patch({ notice: null }), 9000)
}

function upsert(list: Segment[], s: Segment): Segment[] {
  const i = list.findLastIndex((x) => x.id === s.id)
  if (i < 0) return [...list, s]
  const next = [...list]
  next[i] = s
  return next
}

export async function initStore(): Promise<void> {
  // Subscribe before requesting the snapshot; otherwise events in between would be lost.
  const early: (() => void)[] = []
  const on = <K extends keyof PushEvents>(c: K, fn: (d: PushEvents[K]) => void): void => void api.on(c, (d) => (state ? fn(d) : void early.push(() => fn(d))))
  listen(on)
  const snap = await api.snapshot()
  const segments = snap.sessionId ? await api.segments(snap.sessionId) : []
  const speakers = snap.sessionId ? await api.speakers(snap.sessionId) : []
  state = {
    settings: snap.settings, version: snap.version, tier: snap.tier, sessionId: snap.sessionId, overlay: snap.overlayVisible, calm: snap.look.calm,
    engine: snap.engine, capturing: snap.capturing, input: snap.input, restored: false, power: snap.power, engineInUse: snap.engineInUse, cuda: snap.cuda, update: snap.update, acceleration: snap.acceleration, segments, speakers, completion: snap.completion,
    live: null, elapsedMs: snap.elapsedMs, speech: false, backlog: 0, stats: null, notice: null, packLoads: {}, download: null
  }
  applyLook(snap.look)
  early.forEach((f) => f())
  // Report failed actions instead of ignoring them.
  window.addEventListener('unhandledrejection', () => notify('action-failed'))
}

function listen(on: <K extends keyof PushEvents>(c: K, fn: (d: PushEvents[K]) => void) => void): void {
  on('look', applyLook)
  on('settings', (settings) => {
    patch({ settings })
    void api.snapshot().then((s) => patch({ tier: s.tier }))
  })
  on('overlay', (overlay) => patch({ overlay }))
  on('power', (power) => patch({ power }))
  on('engines', (engineInUse) => patch({ engineInUse }))
  on('cuda', (cuda) => patch({ cuda }))
  on('update', (update) => patch({ update }))
  on('acceleration', (acceleration) => patch({ acceleration }))
  on('download', (download) => patch({ download }))
  on('session', (sessionId) => {
    if (sessionId) patch({ sessionId, segments: [], speakers: [], live: null, elapsedMs: 0, backlog: 0, stats: null, capturing: true, input: null, restored: false })
    else patch({ sessionId: null, live: null, input: null, restored: false })
  })
  on('completion', (completion) => patch({ completion }))
  on('pack', ({ id, done }) => {
    const { packLoads } = getState()
    if (id in packLoads) patch({ packLoads: { ...packLoads, [id]: done } })
  })
  on('speakers', ({ id, speakers }) => {
    if (id !== getState().sessionId) return
    const known = new Set(speakers.map((s) => s.id))
    const stale = getState().segments.some((s) => s.spk && !known.has(s.spk))
    patch({ speakers })
    // Captions of a merged speaker now belong to the target speaker.
    if (stale) void api.segments(id).then((segments) => patch({ segments }))
  })
  on('engine', (e) => {
    switch (e.type) {
      case 'state':
        if (e.state !== 'running') level.rms = 0
        patch({ engine: e.state, ...(e.state === 'idle' || e.state === 'error' ? { live: null } : {}) })
        if (e.state === 'error' && e.code) notify(e.code, e.detail, true)
        if (e.state === 'loading' && !getState().elapsedMs) notify(null)
        break
      case 'live':
        patch({ live: e.caption })
        break
      case 'segment': {
        const live = getState().live
        patch({ segments: upsert(getState().segments, e.segment), ...(live && live.id <= e.segment.id ? { live: null } : {}) })
        break
      }
      case 'level':
        level.rms = e.rms
        if (Math.floor(e.elapsedMs / 1000) !== Math.floor(getState().elapsedMs / 1000) || e.speech !== getState().speech) {
          patch({ elapsedMs: e.elapsedMs, speech: e.speech })
        }
        break
      case 'capture':
        level.rms = 0
        patch({ capturing: e.ok })
        break
      case 'input': {
        const before = getState().input
        const restored = !!before?.fallback && !e.input.fallback
        patch({ input: e.input, restored: restored || (getState().restored && !e.input.fallback) })
        if (restored) setTimeout(() => patch({ restored: false }), 8000)
        break
      }
      case 'stats':
        patch({ stats: e.stats, backlog: e.stats.asrLagMs })
        break
      case 'notice':
        notify(e.code, e.detail, GRAVE.includes(e.code) || STICKY.test(e.code))
        break
    }
  })
}

export const setSettings = (p: Partial<Settings>): Promise<Settings> => api.setSettings(p)

export const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  const p = (n: number): string => String(n).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`
}
export const gb = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`)
