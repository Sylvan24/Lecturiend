import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import type { Settings } from '../shared/types'

const file = (): string => join(app.getPath('userData'), 'settings.json')

function freeBytes(path: string): number {
  try {
    const s = statfsSync(path)
    return s.bavail * s.bsize
  } catch {
    return 0
  }
}

/**
 * Models take several gigabytes, so by default they go to the drive the app was
 * installed on when that is not the system drive, else to the roomiest other drive.
 */
export function suggestDataDir(): string {
  const system = (process.env.SystemDrive ?? 'C:').toUpperCase()
  const own = parse(app.getPath('exe')).root.slice(0, 2).toUpperCase()
  if (app.isPackaged && own !== system && freeBytes(own + '\\') > 15e9) return join(own + '\\', 'LecturiendData')
  let best = { path: '', free: 0 }
  for (let c = 65; c <= 90; c++) {
    const d = String.fromCharCode(c) + ':'
    if (d === system || !existsSync(d + '\\')) continue
    const free = freeBytes(d + '\\')
    if (free > best.free) best = { path: d + '\\', free }
  }
  return best.free > 15e9 ? join(best.path, 'LecturiendData') : join(app.getPath('userData'), 'data')
}

export const defaults = (): Settings => ({
  uiLang: app.getLocale().startsWith('zh') ? 'zh' : 'en',
  theme: 'system',
  glass: true,
  dataDir: suggestDataDir(),
  audioKind: 'loopback',
  micId: '',
  loopbackId: '',
  srcLang: 'en',
  tgtLang: 'zh',
  tier: 'auto',
  recordAudio: true,
  speakers: true,
  captionMode: 'both',
  fontSize: 22,
  overlay: {
    mode: 'both',
    fontSize: 28,
    opacity: 0.78,
    lines: 2,
    clickThrough: false,
    textColor: '#ffffff',
    bounds: null
  },
  useMirror: app.getLocale() === 'zh-CN',
  onboarded: false,
  slowUntil: {}
})

let current: Settings | null = null

export function getSettings(): Settings {
  if (current) return current
  const base = defaults()
  try {
    const saved = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Settings>
    current = { ...base, ...saved, overlay: { ...base.overlay, ...saved.overlay } }
  } catch {
    current = base
  }
  return current
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const s = getSettings()
  current = { ...s, ...patch, overlay: { ...s.overlay, ...patch.overlay } }
  mkdirSync(dirname(file()), { recursive: true })
  const tmp = file() + '.tmp'
  writeFileSync(tmp, JSON.stringify(current, null, 2))
  renameSync(tmp, file())
  return current
}

export function ensureDataDirs(dir = getSettings().dataDir): { models: string; audio: string; db: string } {
  const models = join(dir, 'models')
  const audio = join(dir, 'recordings')
  mkdirSync(models, { recursive: true })
  mkdirSync(audio, { recursive: true })
  return { models, audio, db: join(dir, 'lecturiend.db') }
}
