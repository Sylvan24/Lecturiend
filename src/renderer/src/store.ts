import { useSyncExternalStore } from 'react'
import type { Api, Look, PushEvents } from '../../shared/api'
import type { DownloadProgress, EngineState, EngineStats, ErrorCode, LiveCaption, Segment, Settings, TierId } from '../../shared/types'
import { translator, type T } from './i18n'

declare global {
  interface Window {
    api: Api & { on<K extends keyof PushEvents>(c: K, fn: (d: PushEvents[K]) => void): () => void }
  }
}
export const api = window.api

export interface UiState {
  settings: Settings
  version: string
  tier: TierId
  sessionId: string | null
  overlay: boolean
  engine: EngineState
  segments: Segment[]
  live: LiveCaption | null
  elapsedMs: number
  speech: boolean
  stats: EngineStats | null
  notice: { code: ErrorCode; detail?: string; sticky: boolean } | null
  download: DownloadProgress | null
}

let state: UiState | null = null
const subs = new Set<() => void>()
/** Audio level changes 12 times a second; it is read by the meter directly and never re-renders the app. */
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
}

export const useT = (): T => translator(useStore((s) => s.settings.uiLang))
export const getState = (): UiState => state!

let noticeTimer: ReturnType<typeof setTimeout> | undefined
export function notify(code: ErrorCode | null, detail?: string, sticky = false): void {
  clearTimeout(noticeTimer)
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
  const snap = await api.snapshot()
  state = {
    settings: snap.settings, version: snap.version, tier: snap.tier, sessionId: snap.sessionId, overlay: snap.overlayVisible,
    engine: snap.sessionId ? 'running' : 'idle', segments: snap.sessionId ? await api.segments(snap.sessionId) : [],
    live: null, elapsedMs: 0, speech: false, stats: null, notice: null, download: null
  }
  applyLook(snap.look)
  api.on('look', applyLook)
  api.on('settings', (settings) => {
    patch({ settings })
    void api.snapshot().then((s) => patch({ tier: s.tier }))
  })
  api.on('overlay', (overlay) => patch({ overlay }))
  api.on('download', (download) => patch({ download }))
  api.on('session', (sessionId) => {
    if (sessionId) patch({ sessionId, segments: [], live: null, elapsedMs: 0, stats: null })
    else patch({ sessionId: null, live: null })
  })
  api.on('engine', (e) => {
    switch (e.type) {
      case 'state':
        patch({ engine: e.state, ...(e.state === 'idle' || e.state === 'error' ? { live: null } : {}) })
        if (e.state === 'error' && e.code) notify(e.code, e.detail, true)
        if (e.state === 'loading') notify(null)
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
      case 'stats':
        patch({ stats: e.stats })
        break
      case 'notice':
        notify(e.code, e.detail)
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
