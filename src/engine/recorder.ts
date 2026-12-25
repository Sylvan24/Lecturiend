import type { AudioConfig, ErrorCode } from '../shared/types'
import { AudioSource, SAMPLE_RATE, WavWriter } from './audio'

export type RecorderEvent =
  | { type: 'ready' }
  | { type: 'level'; rms: number; elapsedMs: number }
  /** Heartbeat sent every second, which distinguishes a blocked recorder from an idle one. */
  | { type: 'alive' }
  /** Whether audio is arriving from the device. */
  | { type: 'capture'; ok: boolean }
  /** Audio is missing at this position in the recording. */
  | { type: 'gap'; atMs: number; lostMs: number }
  | { type: 'notice'; code: ErrorCode; detail?: string }
  /** A file source has been played to its end. */
  | { type: 'ended' }
  | { type: 'closed'; durationMs: number }

/** Minimum duration of a reported gap. Opening a device takes up to one second. */
const GAP_MS = 1500
/** A working device delivers data continuously, including silence. A longer interruption is a fault. */
const QUIET_MS = 2500

/**
 * Captures audio and writes it to disk. The recorder runs in its own process, so neither a crash nor an overload of
 * recognition or translation affects the recording. The file is the only interface to the engine.
 */
export class Recorder {
  private wav: WavWriter | null = null
  private source: AudioSource | null = null
  private lastLevel = 0
  private sum = 0
  private count = 0
  private peak = 0
  private warned = false
  /** Samples received by this instance. The file may contain more from a previous one. */
  private heard = 0
  /** Time at which audio was last received. */
  private heardAt = 0
  /** Start of the current interruption, or null while audio is arriving. */
  private missingSince: number | null = null
  /** Capture state last reported to the main process; unknown to a new instance. */
  private told: boolean | null = null
  private readonly timer: NodeJS.Timeout

  constructor(
    private readonly helper: string,
    private audio: AudioConfig,
    private readonly emit: (e: RecorderEvent) => void,
    /** Time at which a previous recorder of this session failed, and the amount of audio it had received. */
    private readonly failed: { at: number; heardMs: number } | null = null
  ) {
    this.timer = setInterval(() => this.look(), 1000)
  }

  /** Appends if the file exists, for example after a restart. */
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

  /** Starts capturing. After a restart, the interruption since the failure of the previous recorder is recorded as a gap. */
  begin(): void {
    const { failed, wav } = this
    // Audio received by the previous recorder may not have reached the disk completely.
    this.resume(failed ? failed.at - Math.max(0, failed.heardMs - (wav?.durationMs ?? 0)) : undefined)
  }

  pause(): void {
    this.source?.stop()
    this.source = null
    this.missingSince = null
    this.tell(true)
  }

  /** The computer enters sleep mode. Audio is missing until it wakes up. */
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
