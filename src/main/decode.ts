import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { rmSync } from 'node:fs'
import type { ErrorCode } from '../shared/types'
import { bin } from './paths'

/** What Windows plays with the codecs it comes with, and Ogg, which the helper reads. Offered in the file dialog; anything else may be dropped in. */
export const MEDIA_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'wma', 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', '3gp', 'mpg', 'mpeg', 'ts', 'ogg', 'oga', 'opus']

/** A network drive that went away, or a codec that hangs: progress is reported five times a second. */
const STALL_MS = 60_000

export interface Decoding {
  /** Length of the sound in ms, or why there is none; null after stop(). `damaged`: the file could only be read up to there. */
  result: Promise<{ ms: number; damaged: boolean } | ErrorCode | null>
  stop(): void
}

/** Copy the sound of a media file into a 16 kHz mono WAV. The file itself is only read. */
export function decodeMedia(from: string, to: string, onProgress: (ms: number, total: number) => void): Decoding {
  const p = spawn(bin('bin', 'lecturiend-helper.exe'), ['decode', from, to], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
  let ms = 0
  let stopped = false
  let damaged = false
  let timer: NodeJS.Timeout | undefined
  const watch = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => p.kill(), STALL_MS)
  }
  watch()
  createInterface({ input: p.stderr }).on('line', (line) => {
    try {
      const e = JSON.parse(line) as { event: string; ms?: number; total?: number }
      if (e.ms !== undefined) ms = e.ms
      watch()
      damaged ||= e.event === 'damaged'
      if (e.event === 'progress') onProgress(ms, e.total ?? 0)
    } catch {
      // Not a status line.
    }
  })
  // The helper may be gone already when stop() closes its input.
  p.stdin.on('error', () => {})
  const result = new Promise<{ ms: number; damaged: boolean } | ErrorCode | null>((done) => {
    p.on('error', () => done('import-failed'))
    // "close" comes after the last status line, "exit" may not.
    p.on('close', (code) => {
      clearTimeout(timer)
      const ok = !stopped && code === 0 && ms > 0
      // Half a copy is of no use and takes space.
      if (!ok) rmSync(to, { force: true, maxRetries: 5, retryDelay: 50 })
      done(stopped ? null : ok ? { ms, damaged } : code === 7 ? 'import-disk' : 'import-failed')
    })
  })
  return {
    result,
    stop: () => {
      stopped = true
      p.kill()
    }
  }
}
