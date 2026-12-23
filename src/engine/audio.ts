import { spawn, type ChildProcess } from 'node:child_process'
import { open, readFile, type FileHandle } from 'node:fs/promises'
import type { EngineStart, ErrorCode } from '../shared/types'

export const SAMPLE_RATE = 16000

export interface AudioCallbacks {
  onPcm(pcm: Int16Array): void
  onNotice(code: ErrorCode, detail?: string): void
  onDropped(frames: number): void
  /** Only file sources end by themselves. */
  onEnd?(): void
}

type AudioConfig = EngineStart['audio']

/** Captures 16 kHz mono PCM through the native helper and reconnects by itself. */
export class AudioSource {
  private child: ChildProcess | null = null
  private closed = false
  private retry: NodeJS.Timeout | null = null
  private failures = 0
  private odd: Buffer | null = null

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
    // After repeated failures of a chosen device fall back to the Windows default.
    const id = deviceId && this.failures < 3 ? deviceId : ''
    const child = spawn(this.helper, ['capture', kind, ...(id ? [id] : [])], { windowsHide: true })
    this.child = child
    this.odd = null
    child.stdin.on('error', () => {})
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      this.failures = 0
      let b = this.odd ? Buffer.concat([this.odd, chunk]) : chunk
      this.odd = b.length % 2 ? b.subarray(b.length - 1) : null
      if (this.odd) b = b.subarray(0, b.length - 1)
      const pcm = new Int16Array(b.length / 2)
      for (let i = 0; i < pcm.length; i++) pcm[i] = b.readInt16LE(i * 2)
      this.cb.onPcm(pcm)
    })
    let err = ''
    child.stderr.on('data', (d: Buffer) => {
      err += d.toString()
      const lines = err.split('\n')
      err = lines.pop() ?? ''
      for (const l of lines) {
        try {
          const e = JSON.parse(l) as { event: string; frames?: number }
          if (e.event === 'dropped') this.cb.onDropped(e.frames ?? 0)
        } catch {
          /* not a status line */
        }
      }
    })
    const ended = (code: number | null): void => {
      if (this.child !== child || this.closed) return
      this.child = null
      this.failures++
      this.cb.onNotice(code === 4 ? 'device-lost' : 'device-open', String(code))
      this.retry = setTimeout(() => this.spawnHelper(), Math.min(5000, 500 * this.failures))
    }
    child.on('exit', ended)
    child.on('error', () => ended(null))
  }

  /** Feeds a 16 kHz mono 16-bit WAV at a multiple of real time. Used by tests and benchmarks. */
  private async playFile(path: string, speed: number): Promise<void> {
    const b = await readFile(path)
    const at = b.indexOf('data', 12, 'latin1') + 8
    const pcm = new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.length - ((b.length - at) % 2)))
    const step = SAMPLE_RATE / 25
    const t0 = performance.now()
    for (let i = 0; i < pcm.length && !this.closed; i += step) {
      const due = i / 16 / speed - (performance.now() - t0)
      if (due > 1) await new Promise((r) => setTimeout(r, due))
      this.cb.onPcm(pcm.slice(i, i + step))
    }
    if (!this.closed) this.cb.onEnd?.()
  }
}

/** Keeps the most recent audio so finished sentences can be decoded again. */
export class AudioHistory {
  private readonly buf: Float32Array
  /** Total samples ever written. */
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
   * Quietest point in a window: the safest place to cut between two words.
   * Distance from the expected position is penalised, so a gap inside a
   * neighbouring word does not win over the real boundary.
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

/** Crash-safe WAV writer: the header is refreshed while recording. */
export class WavWriter {
  private bytes = 0
  private sinceHeader = 0
  private tail: Promise<void> = Promise.resolve()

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
    } catch {
      fh = await open(path, 'w+')
    }
    const w = new WavWriter(fh, onError)
    w.bytes = Math.max(0, size - 44) & ~1
    await w.header()
    return w
  }

  get durationMs(): number {
    return this.bytes / 32
  }

  write(pcm: Int16Array): void {
    const b = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const pos = 44 + this.bytes
    this.bytes += b.length
    this.sinceHeader += b.length
    const header = this.sinceHeader > 32000 * 5
    if (header) this.sinceHeader = 0
    this.tail = this.tail
      .then(async () => {
        await this.fh.write(b, 0, b.length, pos)
        if (header) await this.header()
      })
      .catch(this.onError)
  }

  async close(): Promise<void> {
    await this.tail
    try {
      await this.header()
    } finally {
      await this.fh.close()
    }
  }

  private async header(): Promise<void> {
    const h = Buffer.alloc(44)
    h.write('RIFF', 0)
    h.writeUInt32LE(Math.min(0xffffffff, 36 + this.bytes), 4)
    h.write('WAVEfmt ', 8)
    h.writeUInt32LE(16, 16)
    h.writeUInt16LE(1, 20)
    h.writeUInt16LE(1, 22)
    h.writeUInt32LE(SAMPLE_RATE, 24)
    h.writeUInt32LE(SAMPLE_RATE * 2, 28)
    h.writeUInt16LE(2, 32)
    h.writeUInt16LE(16, 34)
    h.write('data', 36)
    h.writeUInt32LE(Math.min(0xffffffff, this.bytes), 40)
    await this.fh.write(h, 0, 44, 0)
  }
}
