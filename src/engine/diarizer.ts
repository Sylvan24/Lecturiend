import { TranscribeModel, type BackendInfo, type DiarizeSession, type DiarizeStream } from 'transcribe-cpp'
import { cpuDevice } from './recognizer'
import { SpeakerTracker, type SpeakerSample, type Turn } from './speakers'
import { Voiceprint } from './voiceprint'

/** New audio per step on the CPU. Longer is cheaper and later. */
const CPU_HOP_MS = 10_000
const CPU_CONTEXT_MS = 3000
/** The live model advances in steps of 0.72 s; smaller pieces gain nothing. */
const GPU_STEP_MS = 720
/** Turns older than this are settled and no longer needed. */
const KEEP_MS = 120_000

type Slice = (t0Ms: number, t1Ms: number) => Promise<Float32Array>

export interface DiarizerOptions {
  modelPath: string
  /** Model that compares voices; optional. */
  voicePath: string | null
  gpu: BackendInfo | null
  threads: number
  startMs: number
  /** Voices known from before a restart, or enrolled by the user. */
  voices: SpeakerSample[]
  /** Reads earlier audio of this recording. */
  slice: Slice
  onSample(s: SpeakerSample): void
  onMerge(from: number, into: number): void
}

/**
 * Who spoke when, in session time.
 *
 * The block tracker decides who somebody is. It needs 0.06 CPU cores but answers
 * up to ten seconds late. With a GPU the model also listens live (on a CPU that
 * would take 1.8 cores) and answers after a second; its channels get their
 * identity from the tracker. The live mode alone must not name anyone: given
 * samples of absent people it put their names on strangers.
 */
export class Diarizer {
  /** Everything before this time has been attributed. */
  throughMs: number
  /** Everything before this time has been checked by the tracker. */
  settledMs: number
  private blocks: Turn[] = []
  private channels: Turn[] = []
  private readonly tracker: SpeakerTracker
  private stream: DiarizeStream | null = null
  private streamStart: number
  private epoch = 0
  /** Shared talking time of live channels and tracked speakers. */
  private readonly shared = new Map<number, Map<number, number>>()
  private buffer: Float32Array[] = []
  private bufferedMs = 0
  private endMs: number
  private blockStart: number
  private speechInBlock = false

  private constructor(
    private readonly models: TranscribeModel[],
    private readonly session: DiarizeSession,
    private readonly live: DiarizeSession | null,
    private readonly opt: DiarizerOptions
  ) {
    this.throughMs = this.settledMs = this.endMs = this.blockStart = this.streamStart = opt.startMs
    const print = opt.voicePath ? new Voiceprint(opt.voicePath) : null
    this.tracker = new SpeakerTracker((p) => this.session.run(p), undefined, (s) => opt.onSample(s), print && ((pcm) => print.embed(pcm)), opt.onMerge)
    this.tracker.seed(opt.voices)
  }

  static async load(opt: DiarizerOptions): Promise<Diarizer> {
    const device = opt.gpu ?? (await cpuDevice())
    const model = await TranscribeModel.load(opt.modelPath, { device })
    // A live stream occupies its model, so the tracker gets one of its own.
    const live = opt.gpu ? await TranscribeModel.load(opt.modelPath, { device }) : null
    const nThreads = opt.gpu ? 2 : opt.threads
    const d = new Diarizer(live ? [model, live] : [model], model.createDiarizeSession({ nThreads }), live?.createDiarizeSession({ nThreads }) ?? null, opt)
    await d.restart()
    return d
  }

  /** Turns in session time. Speaker 0 is a voice that cannot be named (yet). */
  get turns(): Turn[] {
    if (!this.live) return this.blocks.map((t) => ({ ...t, speakerId: this.tracker.current(t.speakerId) }))
    const names = new Map<number, number>()
    for (const [channel, by] of this.shared) {
      const total = new Map<number, number>()
      for (const [id, n] of by) total.set(this.tracker.current(id), (total.get(this.tracker.current(id)) ?? 0) + n)
      const [best] = [...total].sort((a, b) => b[1] - a[1])
      if (best) names.set(channel, best[0])
    }
    return this.channels.map((t) => ({ ...t, speakerId: names.get(t.speakerId) ?? 0 }))
  }

  /** Returns true when new turns are available. */
  async feed(pcm: Float32Array, speech: boolean): Promise<boolean> {
    this.buffer.push(pcm)
    this.bufferedMs += pcm.length / 16
    this.endMs += pcm.length / 16
    this.speechInBlock ||= speech
    let news = false
    if (this.stream && this.bufferedMs >= GPU_STEP_MS) {
      const u = await this.stream.feed(this.takeBuffer())
      this.hear(u.segments)
      this.throughMs = this.streamStart + u.processedMs
      news = true
    }
    if (this.endMs - this.blockStart >= CPU_HOP_MS) {
      await this.track()
      news = true
    }
    return news
  }

  /** Attribute everything heard so far, for example at a pause. */
  async flush(): Promise<void> {
    if (this.stream) {
      await this.stream.feed(this.takeBuffer())
      this.hear((await this.stream.flush()).segments)
      this.stream = null
    }
    await this.track()
    this.throughMs = this.endMs
  }

  /** Continue after flush(). */
  async restart(): Promise<void> {
    if (!this.live || this.stream) return
    this.stream = await this.live.stream({ family: { kind: 'nemotron3_diar_diarize', preset: 'low_latency' } })
    this.streamStart = this.endMs
    this.epoch++
  }

  private takeBuffer(): Float32Array {
    const pcm = concat(this.buffer)
    this.buffer = []
    this.bufferedMs = 0
    return pcm
  }

  private hear(segments: Turn[]): void {
    const old = this.endMs - KEEP_MS
    this.channels = [
      ...this.channels.filter((t) => t.t1Ms <= this.streamStart && t.t1Ms > old),
      ...segments
        .map((t) => ({ t0Ms: t.t0Ms + this.streamStart, t1Ms: t.t1Ms + this.streamStart, speakerId: this.epoch * 100 + t.speakerId }))
        .filter((t) => t.t1Ms > old)
    ]
  }

  private async track(): Promise<void> {
    const fresh = this.blockStart
    if (!this.live) this.takeBuffer()
    if (this.speechInBlock && this.endMs > fresh) {
      const from = Math.max(0, fresh - CPU_CONTEXT_MS)
      const turns = await this.tracker.track(await this.opt.slice(from, this.endMs), from, fresh)
      this.blocks = [...this.blocks.filter((t) => t.t1Ms > this.endMs - KEEP_MS), ...turns]
      this.compare(turns)
    }
    this.speechInBlock = false
    this.blockStart = this.settledMs = this.endMs
    if (!this.live) this.throughMs = this.endMs
  }

  private compare(turns: Turn[]): void {
    for (const c of this.channels) {
      for (const t of turns) {
        const n = Math.min(c.t1Ms, t.t1Ms) - Math.max(c.t0Ms, t.t0Ms)
        if (n <= 0 || !t.speakerId) continue
        const by = this.shared.get(c.speakerId) ?? new Map<number, number>()
        this.shared.set(c.speakerId, by.set(t.speakerId, (by.get(t.speakerId) ?? 0) + n))
      }
    }
  }

  dispose(): void {
    this.models.forEach((m) => m.dispose())
  }
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** Speaker of a caption. 0 means someone spoke but it is not clear who. */
export function speakerOf(turns: Turn[], t0: number, t1: number): { spk: number; mixed: boolean } {
  const time = new Map<number, number>()
  for (const t of turns) {
    const n = Math.min(t.t1Ms, t1) - Math.max(t.t0Ms, t0)
    if (n > 0) time.set(t.speakerId, (time.get(t.speakerId) ?? 0) + n)
  }
  const [first, second] = [...time].sort((a, b) => b[1] - a[1])
  if (!first) return { spk: 0, mixed: false }
  return { spk: first[0], mixed: second !== undefined && second[1] >= 600 && second[1] >= first[1] * 0.35 }
}
