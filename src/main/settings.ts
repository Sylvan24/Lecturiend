import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import type { Settings } from '../shared/types'
import { cleanSettings } from './clean'
import { log } from './log'

const file = (): string => join(app.getPath('userData'), 'settings.json')

function freeBytes(path: string): number {
  try {
    const s = statfsSync(path)
    return s.bavail * s.bsize
  } catch {
    return 0
  }
}

/** Folders this app would have chosen before, on any drive. Found again when the settings are lost: the one used last. */
function knownDataDir(): string | null {
  // A test with a profile of its own must never get hold of real recordings.
  if (process.env.LECTURIEND_USER_DATA) return null
  const own = join(app.getPath('userData'), 'data')
  const all = [own, ...Array.from({ length: 26 }, (_, i) => join(String.fromCharCode(65 + i) + ':\\', 'LecturiendData'))]
  const used = (d: string): number => Math.max(0, ...['lecturiend.db', 'lecturiend.db-wal'].map((f) => statSync(join(d, f), { throwIfNoEntry: false })?.mtimeMs ?? 0))
  const [last] = all.map((d) => ({ d, at: used(d) })).sort((a, b) => b.at - a.at)
  return last.at ? last.d : null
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
  dataDir: '',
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

function read(path: string): Partial<Settings> | null {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

/**
 * The settings say where recordings and transcripts are, so losing them would look like losing those. The last good file
 * is kept beside it, a damaged one is put aside, and without either the usual places are searched.
 */
export function getSettings(): Settings {
  if (current) return current
  const base = defaults()
  let saved = read(file())
  if (saved) {
    try {
      copyFileSync(file(), file() + '.bak')
    } catch (e) {
      log('settings', e)
    }
  } else {
    if (existsSync(file())) {
      log('settings', 'damaged, using the copy')
      try {
        renameSync(file(), join(dirname(file()), `settings.damaged-${Date.now()}.json`))
      } catch (e) {
        log('settings', e)
      }
    }
    saved = read(file() + '.bak')
  }
  current = cleanSettings(saved, base)
  current.dataDir ||= knownDataDir() ?? suggestDataDir()
  return current
}

function write(s: Settings): void {
  mkdirSync(dirname(file()), { recursive: true })
  const tmp = file() + '.tmp'
  writeFileSync(tmp, JSON.stringify(s, null, 2), { flush: true })
  renameSync(tmp, file())
}

/** Takes effect at once, even if the disk is full and the file cannot be written; the next change tries again. */
export function saveSettings(patch: Partial<Settings>): Settings {
  const s = getSettings()
  current = cleanSettings({ ...s, ...patch, overlay: { ...s.overlay, ...patch.overlay } }, s)
  try {
    write(current)
  } catch (e) {
    log('settings', e)
  }
  return current
}

/** Where the data is must not be wrong after a restart, so here a failure to write counts. */
export function saveDataDir(dataDir: string): void {
  const next = { ...getSettings(), dataDir }
  write(next)
  current = next
}

export function ensureDataDirs(dir = getSettings().dataDir): { models: string; audio: string; db: string } {
  const models = join(dir, 'models')
  const audio = join(dir, 'recordings')
  mkdirSync(models, { recursive: true })
  mkdirSync(audio, { recursive: true })
  return { models, audio, db: join(dir, 'lecturiend.db') }
}
