import type { AudioConfig, ErrorCode } from '../shared/types'
import { AudioSource, SAMPLE_RATE, WavWriter } from './audio'

export type RecorderEvent =
  | { type: 'ready' }
  | { type: 'level'; rms: number; elapsedMs: number }
  /** Sent every second, so that a recorder that hangs can be told from one that has nothing to say. */
  | { type: 'alive' }
  /** Whether sound is arriving from the device. */
  | { type: 'capture'; ok: boolean }
  /** Sound is missing at this place in the recording. */
  | { type: 'gap'; atMs: number; lostMs: number }
  | { type: 'notice'; code: ErrorCode; detail?: string }
  /** A file source has been played to its end. */
  | { type: 'ended' }
  | { type: 'closed'; durationMs: number }

/** Opening a device takes up to a second. Longer than this without sound is worth a note. */
const GAP_MS = 1500
/** A device sends sound all the time, silence too. When it stops, something is wrong. */
const QUIET_MS = 2500

/**
 * Captures sound and writes it to disk, and does nothing else. It runs in its
 * own process, so neither a crash nor an overload of recognition or translation
 * can cost any audio. The file is the only link to the engine.
 */
export class Recorder {
  private wav: WavWriter | null = null
  private source: AudioSource | null = null
  private lastLevel = 0
  private sum = 0
  private count = 0
  private peak = 0
  private warned = false
  /** What this recorder has heard. The file may hold more, from one before it. */
  private heard = 0
  /** When sound arrived last. */
  private heardAt = 0
  /** Since when sound should be arriving and does not. */
  private missingSince: number | null = null
  /** What the main process believes about it; a new recorder does not know. */
  private told: boolean | null = null
  private readonly timer: NodeJS.Timeout

  constructor(
    private readonly helper: string,
    private audio: AudioConfig,
    private readonly emit: (e: RecorderEvent) => void,
    /** An earlier recorder of this session failed at this time, after hearing this much. */
    private readonly failed: { at: number; heardMs: number } | null = null
  ) {
    this.timer = setInterval(() => this.look(), 1000)
  }

  /** Appends when the file exists, for example after a restart. */
  async open(path: string): Promise<void> {
    this.wav = await WavWriter.create(path, (e) => this.emit({ type: 'notice', code: 'disk-write', detail: e.message }))
    this.emit({ type: 'ready' })
  }

  resume(since = Date.now()): void {
    if (this.source || !this.wav) return
    this.missingSince ??= since
    this.source = new AudioSource(this.helper, this.audio, {
      onPcm: (p) => this.onPcm(p),
      onNotice: (code, detail) => this.emit({ type: 'notice', code, detail }),
      onLost: (ms) => this.emit({ type: 'gap', atMs: this.wav!.durationMs, lostMs: ms }),
      onEnd: () => this.emit({ type: 'ended' })
    })
    this.source.start()
  }

  /** After the first opening: goes on where an earlier recorder failed. */
  begin(): void {
    const { failed, wav } = this
    // Some of what it had heard may never have reached the disk.
    this.resume(failed ? failed.at - Math.max(0, failed.heardMs - (wav?.durationMs ?? 0)) : undefined)
  }

  pause(): void {
    this.source?.stop()
    this.source = null
    this.missingSince = null
    this.tell(true)
  }

  /** The computer goes to sleep. What is said until it wakes is missing. */
  suspend(): void {
    if (!this.source) return
    this.source.stop()
    this.source = null
    this.missingSince ??= Date.now()
  }

  wake(): void {
    if (this.missingSince !== null) this.resume()
  }

  setAudio(audio: AudioConfig): void {
    this.audio = audio
    this.source?.switchTo(audio)
  }

  async close(): Promise<void> {
    this.pause()
    clearInterval(this.timer)
    const durationMs = (await this.wav?.close().catch((e: Error) => this.emit({ type: 'notice', code: 'disk-write', detail: e.message }))) ?? this.wav?.durationMs ?? 0
    this.emit({ type: 'closed', durationMs })
  }

  private tell(ok: boolean): void {
    if (this.told === ok) return
    this.told = ok
    this.emit({ type: 'capture', ok })
  }

  private look(): void {
    this.emit({ type: 'alive' })
    if (!this.source || Date.now() - Math.max(this.heardAt, this.missingSince ?? 0) < QUIET_MS) return
    this.missingSince ??= this.heardAt
    this.tell(false)
    this.emit({ type: 'level', rms: 0, elapsedMs: this.wav!.durationMs })
  }

  private onPcm(pcm: Int16Array): void {
    const wav = this.wav!
    this.heardAt = Date.now()
    if (this.missingSince !== null) {
      const lostMs = this.heardAt - this.missingSince
      this.missingSince = null
      if (lostMs >= GAP_MS) this.emit({ type: 'gap', atMs: wav.durationMs, lostMs })
    }
    this.tell(true)
    wav.write(pcm)
    this.heard += pcm.length
    for (const v of pcm) this.sum += v * v
    this.count += pcm.length
    if (this.count < SAMPLE_RATE * 0.08) return
    const rms = Math.sqrt(this.sum / this.count) / 32768
    this.sum = this.count = 0
    this.peak = Math.max(this.peak, rms)
    const now = performance.now()
    if (now - this.lastLevel > 80) {
      this.lastLevel = now
      this.emit({ type: 'level', rms, elapsedMs: wav.durationMs })
    }
    if (!this.warned && this.heard > SAMPLE_RATE * 12 && this.peak < 0.0006) {
      this.warned = true
      this.emit({ type: 'notice', code: 'silent-input' })
    }
  }
}
