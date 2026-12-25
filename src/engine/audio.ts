import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { open, readFile, type FileHandle } from 'node:fs/promises'
import type { AudioConfig, ErrorCode } from '../shared/types'

export const SAMPLE_RATE = 16000

/** The device that delivers the audio, which is not necessarily the selected one. */
export interface ActiveDevice {
  name: string
  /** The selected device is unavailable, and the Windows default device replaces it. */
  fallback: boolean
}

export interface AudioCallbacks {
  onPcm(pcm: Int16Array): void
  onDevice?(d: ActiveDevice): void
  /** The device stopped delivering audio and is being reopened. */
  onInterrupted?(): void
  onNotice(code: ErrorCode, detail?: string): void
  /** Audio was lost while the device remained open; duration in ms. */
  onLost(ms: number): void
  /** Emitted by file sources only; devices do not end. */
  onEnd?(): void
}

/** An open device that delivers no data for this long is reopened. */
const STALL_MS = 6000
/** Interval at which the selected device is looked up again after falling back to the default device. */
const RETURN_MS = 30_000
/** Failures of the selected device after which the Windows default device is used. */
const TRIES = 3
/** Result codes of the audio library with a cause that the user can remove. */
const ACCESS_DENIED = -6
const BUSY = -19

/** Captures 16 kHz mono PCM through the native helper and reconnects automatically. */
export class AudioSource {
  private child: ChildProcess | null = null
  private closed = false
  private retry: NodeJS.Timeout | null = null
  private failures = 0
  private stall: NodeJS.Timeout | undefined
  private back: NodeJS.Timeout | undefined
  /** Loss counter of the helper process, which starts at zero for every process. */
  private dropped = 0
  private odd: Buffer | null = null
  /** The present outage has been reported; further attempts to reconnect are not. */
  private reported = false
  /** Consecutive attempts to return to the selected device that failed. */
  private returns = 0

  constructor(
    private readonly helper: string,
    private config: AudioConfig,
    private readonly cb: AudioCallbacks
  ) {}

  start(): void {
    this.closed = false
    if (this.config.kind === 'file') void this.playFile(this.config.path, this.config.speed)
    else this.spawnHelper()
  }

  switchTo(config: AudioConfig): void {
    this.config = config
    this.failures = 0
    this.reported = false
    if (this.closed) return
    this.kill()
    this.spawnHelper()
  }

  stop(): void {
    this.closed = true
    this.kill()
  }

  private kill(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    clearTimeout(this.stall)
    clearTimeout(this.back)
    const c = this.child
    this.child = null
    if (c) {
      c.stdin?.end()
      setTimeout(() => c.exitCode === null && c.kill(), 500).unref()
    }
  }

  private spawnHelper(): void {
    if (this.config.kind === 'file') return
    const { kind, deviceId } = this.config
    // After repeated failures of the selected device, fall back to the Windows default device.
    const id = deviceId && this.failures < TRIES ? deviceId : ''
    // The selected device may have been unavailable only temporarily.
    if (deviceId && !id) this.back = setTimeout(() => this.lookForChosen(deviceId), RETURN_MS * 2 ** Math.min(this.returns, 5))
    this.dropped = 0
    const child = spawn(this.helper, ['capture', kind, ...(id ? [id] : [])], { windowsHide: true })
    this.child = child
    this.odd = null
    child.stdin.on('error', () => {})
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      // Remember that the default device replaces the selected one; otherwise the next failure would retry the
      // missing device.
      if (id || !deviceId) this.failures = this.returns = 0
      this.reported = false
      watch()
      let b = this.odd ? Buffer.concat([this.odd, chunk]) : chunk
      this.odd = b.length % 2 ? b.subarray(b.length - 1) : null
      if (this.odd) b = b.subarray(0, b.length - 1)
      const pcm = new Int16Array(b.length / 2)
      for (let i = 0; i < pcm.length; i++) pcm[i] = b.readInt16LE(i * 2)
      this.cb.onPcm(pcm)
    })
    const watch = (): void => {
      clearTimeout(this.stall)
      this.stall = setTimeout(() => this.child === child && child.kill(), STALL_MS)
    }
    watch()
    let err = ''
    let reason = 0
    child.stderr.on('data', (d: Buffer) => {
      err += d.toString()
      const lines = err.split('\n')
      err = lines.pop() ?? ''
      for (const l of lines) {
        try {
          const e = JSON.parse(l) as { event: string; frames?: number; ms?: number; name?: string; code?: number }
          if (this.child !== child) return
          if (e.event === 'error') reason = e.code ?? 0
          else if (e.event === 'started' || e.event === 'rerouted') this.cb.onDevice?.({ name: e.name ?? '', fallback: !!deviceId && !id })
          else if (e.event === 'dropped' && e.frames) {
            this.cb.onLost((e.frames - this.dropped) / 16)
            this.dropped = e.frames
          } else if (e.event === 'gap' && e.ms) this.cb.onLost(e.ms)
        } catch {
          /* not a status line */
        }
      }
    })
    const ended = (code: number | null): void => {
      if (this.child !== child || this.closed) return
      this.child = null
      clearTimeout(this.stall)
      clearTimeout(this.back)
      this.failures++
      this.cb.onInterrupted?.()
      if (!this.reported) this.cb.onNotice(code === 4 ? 'device-lost' : reason === ACCESS_DENIED ? 'device-denied' : reason === BUSY ? 'device-busy' : 'device-open', `${code} ${reason}`)
      this.reported = true
      this.retry = setTimeout(() => this.spawnHelper(), Math.min(5000, 500 * this.failures))
    }
    // Emitted after the last status line has been read, unlike "exit".
    child.on('close', ended)
    child.on('error', () => ended(null))
  }

  /** Returns to the device selected by the user as soon as Windows lists it again. */
  private lookForChosen(deviceId: string): void {
    execFile(this.helper, ['list'], { windowsHide: true, encoding: 'utf8', timeout: 5000 }, (e, out) => {
      if (this.closed || this.config.kind === 'file' || this.config.deviceId !== deviceId || !this.failures) return
      if (!e && out.includes(JSON.stringify(deviceId))) {
        // A listed device may still be unusable. A single attempt is made at increasing intervals, because each one
        // interrupts the working default device.
        this.returns++
        this.kill()
        this.cb.onInterrupted?.()
        this.failures = TRIES - 1
        this.reported = true
        this.spawnHelper()
      } else this.back = setTimeout(() => this.lookForChosen(deviceId), RETURN_MS)
    })
  }

  /** Feeds a 16 kHz mono 16-bit WAV file at a multiple of real time. Used by tests and benchmarks. */
  private async playFile(path: string, speed: number): Promise<void> {
    const b = await readFile(path)
    const at = b.indexOf('data', 12, 'latin1') + 8
    const pcm = new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.length - ((b.length - at) % 2)))
    const step = SAMPLE_RATE / 25
    const t0 = performance.now()
    for (let i = 0; i < pcm.length && !this.closed; i += step) {
      const due = i / 16 / speed - (performance.now() - t0)
      if (due > 1) await new Promise((r) => setTimeout(r, due))
      if (this.closed) return
      this.cb.onPcm(pcm.slice(i, i + step))
    }
    if (!this.closed) this.cb.onEnd?.()
  }
}

/** Ring buffer of recent audio, so that finished sentences can be decoded again. */
export class AudioHistory {
  private readonly buf: Float32Array
  /** Total number of samples written. */
  private end = 0

  constructor(seconds: number) {
    this.buf = new Float32Array(seconds * SAMPLE_RATE)
  }

  get endMs(): number {
    return this.end / 16
  }

  push(f: Float32Array): void {
    for (const v of f) this.buf[this.end++ % this.buf.length] = v
  }

  slice(t0Ms: number, t1Ms: number): Float32Array {
    const from = Math.max(0, this.end - this.buf.length, Math.round(t0Ms * 16))
    const to = Math.min(this.end, Math.round(t1Ms * 16))
    const out = new Float32Array(Math.max(0, to - from))
    for (let i = 0; i < out.length; i++) out[i] = this.buf[(from + i) % this.buf.length]
    return out
  }

  /**
   * Quietest point in a window, which is the safest position to cut between two words. The distance from the expected
   * position is penalized, so that a gap inside a neighboring word does not win over the actual boundary.
   */
  quietest(t0Ms: number, t1Ms: number, expectedMs: number): number {
    const a = this.slice(t0Ms, t1Ms)
    const w = 480
    if (a.length <= w) return (t0Ms + t1Ms) / 2
    let best = Infinity
    let at = 0
    for (let i = 0; i + w <= a.length; i += 80) {
      let e = 1e-7
      for (let k = i; k < i + w; k++) e += (a[k] * a[k]) / w
      const off = (Math.max(0, t0Ms) + (i + w / 2) / 16 - expectedMs) / 220
      const cost = Math.log(e) + off * off
      if (cost < best) {
        best = cost
        at = i
      }
    }
    return Math.max(0, t0Ms) + (at + w / 2) / 16
  }
}

/** Audio kept in memory while the disk rejects writes: 17 minutes. */
const WAITING_MAX = 32e6
const RETRY_MS = 500
/** Number of attempts to flush pending audio when a file is closed. */
const CLOSE_TRIES = 6

/** A write may be partial, for example when the disk is nearly full. */
export async function writeAll(fh: FileHandle, b: Uint8Array, at: number): Promise<void> {
  for (let done = 0; done < b.length; ) {
    const { bytesWritten } = await fh.write(b, done, b.length - done, at + done)
    if (!bytesWritten) throw new Error('nothing written')
    done += bytesWritten
  }
}

/**
 * Crash-safe WAV writer that refreshes the header while recording. If the disk rejects a write, audio is queued in
 * memory and written later, so a full disk that is cleared in time causes no loss.
 */
export class WavWriter {
  /** Number of bytes accepted and number of bytes on disk. */
  private bytes = 0
  private written = 0
  private sinceHeader = 0
  private readonly waiting: Buffer[] = []
  private pump: Promise<void> | null = null
  private failing = false
  private closing = false

  private constructor(
    private readonly fh: FileHandle,
    private readonly onError: (e: Error) => void
  ) {}

  static async create(path: string, onError: (e: Error) => void): Promise<WavWriter> {
    let fh: FileHandle
    let size = 0
    try {
      fh = await open(path, 'r+')
      size = (await fh.stat()).size
    } catch (e) {
      // Create the file only if it does not exist. Any other error may indicate an existing recording, which the "w"
      // flag would truncate.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      fh = await open(path, 'wx+')
    }
    const w = new WavWriter(fh, onError)
    w.bytes = w.written = Math.max(0, size - 44 - (size % 2))
    await w.header()
    return w
  }

  get durationMs(): number {
    return this.bytes / 32
  }

  write(pcm: Int16Array): void {
    const b = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    if (this.bytes - this.written + b.length > WAITING_MAX) throw new Error('the disk has not taken any sound for too long')
    this.bytes += b.length
    this.waiting.push(b)
    this.pump ??= this.empty().finally(() => (this.pump = null))
  }

  private async empty(): Promise<void> {
    for (let tries = 0; this.waiting.length; ) {
      const b = this.waiting[0]
      try {
        await writeAll(this.fh, b, 44 + this.written)
        this.written += b.length
        this.waiting.shift()
        this.failing = false
        tries = 0
        this.sinceHeader += b.length
        if (this.sinceHeader > 32000 * 5) {
          this.sinceHeader = 0
          await this.header()
        }
      } catch (e) {
        if (!this.failing) this.onError(e as Error)
        this.failing = true
        if (this.closing && ++tries > CLOSE_TRIES) return
        await new Promise((r) => setTimeout(r, RETRY_MS))
      }
    }
  }

  /** Returns the length of the audio on disk. */
  async close(): Promise<number> {
    this.closing = true
    await this.pump
    try {
      await this.header()
    } finally {
      await this.fh.close()
    }
    return this.written / 32
  }

  private async header(): Promise<void> {
    const h = Buffer.alloc(44)
    h.write('RIFF', 0)
    h.writeUInt32LE(Math.min(0xffffffff, 36 + this.written), 4)
    h.write('WAVEfmt ', 8)
    h.writeUInt32LE(16, 16)
    h.writeUInt16LE(1, 20)
    h.writeUInt16LE(1, 22)
    h.writeUInt32LE(SAMPLE_RATE, 24)
    h.writeUInt32LE(SAMPLE_RATE * 2, 28)
    h.writeUInt16LE(2, 32)
    h.writeUInt16LE(16, 34)
    h.write('data', 36)
    h.writeUInt32LE(Math.min(0xffffffff, this.written), 40)
    await writeAll(this.fh, h, 0)
  }
}
