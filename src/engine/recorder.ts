import type { AudioConfig, ErrorCode } from '../shared/types'
import { AudioSource, SAMPLE_RATE, WavWriter } from './audio'

export type RecorderEvent =
  | { type: 'ready' }
  | { type: 'level'; rms: number; elapsedMs: number }
  | { type: 'notice'; code: ErrorCode; detail?: string }
  | { type: 'dropped'; frames: number }
  /** A file source has been played to its end. */
  | { type: 'ended' }
  | { type: 'closed'; durationMs: number }

/**
 * Captures sound and writes it to disk, and does nothing else. It runs in its
 * own process, so neither a crash nor an overload of recognition or translation
 * can cost any audio. The file is the only link to the engine.
 */
export class Recorder {
  private wav!: WavWriter
  private source: AudioSource | null = null
  private lastLevel = 0
  private sum = 0
  private count = 0
  private peak = 0
  private warned = false

  constructor(
    private readonly helper: string,
    private audio: AudioConfig,
    private readonly emit: (e: RecorderEvent) => void
  ) {}

  /** Appends when the file exists, for example after a restart. */
  async open(path: string): Promise<void> {
    this.wav = await WavWriter.create(path, (e) => this.emit({ type: 'notice', code: 'disk-write', detail: e.message }))
    this.emit({ type: 'ready' })
  }

  resume(): void {
    if (this.source) return
    this.source = new AudioSource(this.helper, this.audio, {
      onPcm: (p) => this.onPcm(p),
      onNotice: (code, detail) => this.emit({ type: 'notice', code, detail }),
      onDropped: (frames) => this.emit({ type: 'dropped', frames }),
      onEnd: () => this.emit({ type: 'ended' })
    })
    this.source.start()
  }

  pause(): void {
    this.source?.stop()
    this.source = null
  }

  setAudio(audio: AudioConfig): void {
    this.audio = audio
    this.source?.switchTo(audio)
  }

  async close(): Promise<void> {
    this.pause()
    await this.wav.close().catch((e: Error) => this.emit({ type: 'notice', code: 'disk-write', detail: e.message }))
    this.emit({ type: 'closed', durationMs: this.wav.durationMs })
  }

  private onPcm(pcm: Int16Array): void {
    this.wav.write(pcm)
    for (const v of pcm) this.sum += v * v
    this.count += pcm.length
    if (this.count < SAMPLE_RATE * 0.08) return
    const rms = Math.sqrt(this.sum / this.count) / 32768
    this.sum = this.count = 0
    this.peak = Math.max(this.peak, rms)
    const now = performance.now()
    if (now - this.lastLevel > 80) {
      this.lastLevel = now
      this.emit({ type: 'level', rms, elapsedMs: this.wav.durationMs })
    }
    if (!this.warned && this.wav.durationMs > 12_000 && this.peak < 0.0006) {
      this.warned = true
      this.emit({ type: 'notice', code: 'silent-input' })
    }
  }
}
