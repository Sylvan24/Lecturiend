import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { rmSync } from 'node:fs'
import type { ErrorCode } from '../shared/types'
import { bin } from './paths'

/**
 * Formats supported by the codecs of Windows, plus Ogg, which the helper demuxes itself. Used as the filter of the
 * file dialog; other files may still be dropped.
 */
export const MEDIA_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'wma', 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', '3gp', 'mpg', 'mpeg', 'ts', 'ogg', 'oga', 'opus']

/** Timeout for a disconnected network drive or a blocked codec. Progress is normally reported five times per second. */
const STALL_MS = 60_000

export interface Decoding {
  /**
   * Duration of the audio in ms, or the reason for its absence; null after stop(). `damaged`: the file was readable
   * only up to this position.
   */
  result: Promise<{ ms: number; damaged: boolean } | ErrorCode | null>
  stop(): void
}

/** Extracts the audio of a media file into a 16 kHz mono WAV file. The source file is opened read-only. */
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
  // The helper may have exited before stop() closes its input.
  p.stdin.on('error', () => {})
  const result = new Promise<{ ms: number; damaged: boolean } | ErrorCode | null>((done) => {
    p.on('error', () => done('import-failed'))
    // "close" is emitted after the last status line; "exit" may precede it.
    p.on('close', (code) => {
      clearTimeout(timer)
      const ok = !stopped && code === 0 && ms > 0
      // Remove the incomplete copy, which is of no use.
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
