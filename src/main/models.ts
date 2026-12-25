import { createHash, type Hash } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { mkdir, open, rename, rm, statfs } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isOptional, model, MODELS, modelUrls, TIERS, tierModels, type ModelSpec } from '../shared/catalog'
import type { DownloadProgress, ModelStatus, TierId } from '../shared/types'
import { writeAll } from '../engine/audio'

export const modelPath = (dir: string, id: string): string => join(dir, model(id).file)

/** A file receives its final name only after checksum verification, so comparing the size is a sufficient quick check. */
export function isInstalled(dir: string, m: ModelSpec): boolean {
  const p = join(dir, m.file)
  return existsSync(p) && statSync(p).size === m.bytes
}

export const modelStatus = (dir: string, srcLang: string): ModelStatus[] =>
  MODELS.map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    bytes: m.bytes,
    installed: isInstalled(dir, m),
    source: `https://huggingface.co/${m.repo}`,
    usedBy: (Object.keys(TIERS) as TierId[]).filter((t) => tierModels(t, srcLang).some((x) => x.id === m.id))
  }))

export const missingFor = (dir: string, tier: TierId, optional = false, srcLang = 'en'): ModelSpec[] =>
  tierModels(tier, srcLang).filter((m) => !isInstalled(dir, m) && (optional || !isOptional(m)))

export async function removeModel(dir: string, id: string): Promise<void> {
  await rm(modelPath(dir, id), { force: true })
  await rm(modelPath(dir, id) + '.part', { force: true })
}

async function hashFile(path: string, h: Hash): Promise<void> {
  for await (const c of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(c as Buffer)
}

/**
 * Verifies the checksums of all models and removes damaged ones, so that they can be downloaded again. Returns the
 * number of removed files.
 */
export async function damagedModels(paths: string[]): Promise<number> {
  let n = 0
  for (const p of paths) {
    const spec = MODELS.find((m) => m.file === basename(p))
    if (!spec || !existsSync(p)) continue
    const h = createHash('sha256')
    await hashFile(p, h)
    if (h.digest('hex') === spec.sha256) continue
    // A terminating engine may still hold the file.
    await rm(p, { force: true, maxRetries: 8, retryDelay: 500 })
    n++
  }
  return n
}

const full = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOSPC'

export class Downloader {
  private abort: AbortController | null = null

  get active(): boolean {
    return this.abort !== null
  }

  cancel(): void {
    this.abort?.abort()
  }

  /** Downloads all missing models, resumes partial files and switches between mirrors on failure. */
  async run(
    dir: string,
    specs: ModelSpec[],
    preferMirror: boolean,
    onProgress: (p: DownloadProgress) => void
  ): Promise<boolean> {
    if (this.abort) return false
    const ac = (this.abort = new AbortController())
    const overallTotal = specs.reduce((a, m) => a + m.bytes, 0)
    let finished = 0
    try {
      await mkdir(dir, { recursive: true })
      const fs = await statfs(dir)
      const have = specs.reduce((a, m) => {
        const part = join(dir, m.file + '.part')
        return a + (existsSync(part) ? statSync(part).size : 0)
      }, 0)
      for (const m of specs) {
        const report = (received: number, speed: number, phase: DownloadProgress['phase'], error?: string): void =>
          onProgress({
            modelId: m.id,
            name: m.name,
            received,
            total: m.bytes,
            bytesPerSecond: speed,
            overallReceived: finished + received,
            overallTotal,
            phase,
            error
          })
        if (fs.bavail * fs.bsize < overallTotal - have + 500e6) {
          report(0, 0, 'error', 'disk-full')
          return false
        }
        if (!isInstalled(dir, m)) {
          try {
            await this.fetchModel(dir, m, preferMirror, ac.signal, report)
          } catch (e) {
            report(0, 0, ac.signal.aborted ? 'cancelled' : 'error', full(e) ? 'disk-full' : (e as Error).message)
            return false
          }
        }
        finished += m.bytes
        report(0, 0, 'done')
      }
      return true
    } finally {
      this.abort = null
    }
  }

  private async fetchModel(
    dir: string,
    m: ModelSpec,
    preferMirror: boolean,
    signal: AbortSignal,
    report: (received: number, speed: number, phase: DownloadProgress['phase']) => void
  ): Promise<void> {
    const part = join(dir, m.file + '.part')
    const urls = modelUrls(m, preferMirror)
    let failures = 0
    /** Complete files with a wrong checksum. Unlike `failures`, progress does not reset this number. */
    let damaged = 0
    for (;;) {
      signal.throwIfAborted()
      const have = existsSync(part) ? statSync(part).size : 0
      if (have > m.bytes) await rm(part, { force: true })
      else if (have === m.bytes) {
        report(have, 0, 'verifying')
        const h = createHash('sha256')
        await hashFile(part, h)
        if (h.digest('hex') === m.sha256) break
        await rm(part, { force: true })
        if (++damaged > 2) throw new Error('checksum')
      }
      try {
        const before = existsSync(part) ? statSync(part).size : 0
        await this.pull(urls[(failures + damaged) % urls.length], part, m.bytes, signal, report)
        if (statSync(part).size > before) failures = 0
      } catch (e) {
        signal.throwIfAborted()
        if (full(e)) throw e
        const grew = existsSync(part) && statSync(part).size > have
        failures = grew ? 1 : failures + 1
        if (failures > 5) throw e
        await new Promise((r) => setTimeout(r, 600 * failures))
      }
    }
    await rename(part, join(dir, m.file))
  }

  private async pull(
    url: string,
    part: string,
    total: number,
    signal: AbortSignal,
    report: (received: number, speed: number, phase: DownloadProgress['phase']) => void
  ): Promise<void> {
    const from = existsSync(part) ? statSync(part).size : 0
    // Abort stalled connections instead of waiting indefinitely.
    const stall = new AbortController()
    let timer = setTimeout(() => stall.abort(new Error('stalled')), 30_000)
    const fh = await open(part, from ? 'r+' : 'w')
    try {
      const r = await fetch(url, {
        headers: from ? { range: `bytes=${from}-` } : {},
        signal: AbortSignal.any([signal, stall.signal])
      })
      // HTTP 416: the partial file does not match the remote one. Start again.
      if (r.status === 416) await fh.truncate(0)
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`)
      const resumed = r.status === 206 && (r.headers.get('content-range') ?? `bytes ${from}-`).startsWith(`bytes ${from}-`)
      // A server without range support sends the complete file.
      if (from && !resumed) await fh.truncate(0)
      let pos = resumed ? from : 0
      let mark = performance.now()
      let since = 0
      let speed = 0
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer)
        timer = setTimeout(() => stall.abort(new Error('stalled')), 30_000)
        if (pos + chunk.length > total) throw new Error('longer than expected')
        await writeAll(fh, chunk, pos)
        pos += chunk.length
        since += chunk.length
        const dt = performance.now() - mark
        if (dt > 300) {
          const now = (since / dt) * 1000
          speed = speed ? speed * 0.8 + now * 0.2 : now
          since = 0
          mark = performance.now()
          report(pos, speed, 'downloading')
        }
      }
      if (pos < total) throw new Error('connection closed early')
    } finally {
      clearTimeout(timer)
      await fh.close()
    }
  }
}
