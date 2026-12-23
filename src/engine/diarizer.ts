import { TranscribeModel, type BackendInfo, type DiarizeSession, type DiarizeStream } from 'transcribe-cpp'
import { cpuDevice } from './recognizer'
import { matchSpeakers, SpeakerTracker, soloParts, cutSample, type SpeakerSample, type Turn } from './speakers'

/** New audio per step on the CPU. Longer is cheaper and later. */
const CPU_HOP_MS = 10_000
const CPU_CONTEXT_MS = 3000
/** The live model advances in steps of 0.72 s; smaller pieces gain nothing. */
const GPU_STEP_MS = 720
const GAP_MS = 400
const SAMPLE_MS = 8000
const NEW_SPEAKER_MS = 1200
/** Turns older than this are settled and no longer needed. */
const KEEP_MS = 120_000

type Slice = (t0Ms: number, t1Ms: number) => Promise<Float32Array>

export interface DiarizerOptions {
  modelPath: string
  gpu: BackendInfo | null
  threads: number
  startMs: number
  /** Voices known from before a restart, or enrolled by the user. */
  voices: SpeakerSample[]
  /** Reads earlier audio of this recording. */
  slice: Slice
  onSample(s: SpeakerSample): void
}

/**
 * Who spoke when, in session time. With a GPU the model listens live. Its live
 * mode needs 1.8 CPU cores, so without a GPU the tracker works in blocks, which
 * takes 0.06 cores and names the speaker up to ten seconds later.
 */
export class Diarizer {
  /** Everything before this time has been attributed. */
  throughMs: number
  turns: Turn[] = []
  private readonly tracker: SpeakerTracker
  private stream: DiarizeStream | null = null
  private headMs = 0
  private spans: { id: number; a: number; b: number }[] = []
  private readonly names = new Map<number, number>()
  private samples: SpeakerSample[]
  private nextId: number
  private buffer: Float32Array[] = []
  private bufferedMs = 0
  private endMs: number
  private speechInBlock = false
  private lastLearn = 0
  /** Session time at which the current stream began. */
  private base: number

  private constructor(
    private readonly model: TranscribeModel,
    private readonly session: DiarizeSession,
    private readonly opt: DiarizerOptions
  ) {
    this.throughMs = this.endMs = this.base = opt.startMs
    this.samples = [...opt.voices]
    this.nextId = Math.max(0, ...opt.voices.map((v) => v.id)) + 1
    this.tracker = new SpeakerTracker((p) => this.session.run(p), undefined, (s) => opt.onSample(s))
    this.tracker.seed(opt.voices)
  }

  static async load(opt: DiarizerOptions): Promise<Diarizer> {
    const model = await TranscribeModel.load(opt.modelPath, { device: opt.gpu ?? (await cpuDevice()) })
    const d = new Diarizer(model, model.createDiarizeSession({ nThreads: opt.gpu ? 2 : opt.threads }), opt)
    if (opt.gpu) await d.begin()
    return d
  }

  /** Play the known voices first, so their numbers carry over into the stream. */
  private async begin(): Promise<void> {
    this.stream = await this.session.stream({ family: { kind: 'nemotron3_diar_diarize', preset: 'low_latency' } })
    const gap = new Float32Array(GAP_MS * 16)
    for (const s of this.samples) {
      await this.stream.feed(s.pcm)
      await this.stream.feed(gap)
      this.spans.push({ id: s.id, a: this.headMs, b: this.headMs + s.pcm.length / 16 })
      this.headMs += s.pcm.length / 16 + GAP_MS
    }
  }

  /** Returns true when new turns are available. */
  async feed(pcm: Float32Array, speech: boolean): Promise<boolean> {
    this.buffer.push(pcm)
    this.bufferedMs += pcm.length / 16
    this.endMs += pcm.length / 16
    this.speechInBlock ||= speech
    if (this.bufferedMs < (this.stream ? GPU_STEP_MS : CPU_HOP_MS)) return false
    await this.step()
    return true
  }

  /** Attribute everything heard so far, for example at a pause. */
  async flush(): Promise<void> {
    if (this.stream) {
      const u = await this.stream.flush()
      this.take(u.segments, u.processedMs)
      this.throughMs = this.endMs
      await this.learn()
      this.stream = null
      this.spans = []
      this.headMs = 0
      this.names.clear()
      this.buffer = []
      this.bufferedMs = 0
    } else if (this.bufferedMs) await this.step()
  }

  /** Continue after flush(). */
  async restart(): Promise<void> {
    if (!this.opt.gpu || this.stream) return
    this.base = this.endMs
    await this.begin()
  }

  private async step(): Promise<void> {
    const pcm = concat(this.buffer)
    this.buffer = []
    this.bufferedMs = 0
    if (this.stream) {
      const u = await this.stream.feed(pcm)
      this.take(u.segments, u.processedMs)
      if (this.endMs - this.lastLearn > 5000) await this.learn()
      return
    }
    const fresh = this.endMs - pcm.length / 16
    if (this.speechInBlock) {
      const from = Math.max(0, fresh - CPU_CONTEXT_MS)
      this.turns.push(...(await this.tracker.track(await this.opt.slice(from, this.endMs), from, fresh)))
    }
    this.speechInBlock = false
    this.throughMs = this.endMs
    this.turns = this.turns.filter((t) => t.t1Ms > this.endMs - KEEP_MS)
  }

  /** Translate the live model's numbering and times into ours. */
  private take(segments: Turn[], processedMs: number): void {
    const start = this.base
    if (!this.names.size && this.spans.length && processedMs > this.headMs) {
      for (const [local, id] of matchSpeakers(segments, this.spans)) this.names.set(local, id)
    }
    const here = segments.filter((t) => t.t1Ms > this.headMs)
    for (const local of new Set(here.map((t) => t.speakerId))) {
      if (this.names.has(local)) continue
      const alone = soloParts(here, local).reduce((n, p) => n + p.t1Ms - p.t0Ms, 0)
      if (alone >= NEW_SPEAKER_MS) this.names.set(local, this.nextId++)
    }
    const old = this.endMs - KEEP_MS
    this.turns = [
      ...this.turns.filter((t) => t.t1Ms <= start && t.t1Ms > old),
      ...here
        .map((t) => ({
          t0Ms: Math.max(t.t0Ms, this.headMs) - this.headMs + start,
          t1Ms: t.t1Ms - this.headMs + start,
          speakerId: this.names.get(t.speakerId) ?? 0
        }))
        .filter((t) => t.t1Ms > old)
    ]
    this.throughMs = Math.max(this.throughMs, processedMs - this.headMs + start)
  }

  /** Collect a clean sample of every voice; it restores the numbering after a restart. */
  private async learn(): Promise<void> {
    this.lastLearn = this.endMs
    const from = Math.max(this.base, this.endMs - 60_000)
    const recent = this.turns.filter((t) => t.t0Ms >= from)
    for (const id of new Set(recent.map((t) => t.speakerId))) {
      const known = this.samples.find((s) => s.id === id)
      if (!id || (known && known.score >= SAMPLE_MS)) continue
      const solo = soloParts(recent, id).sort((a, b) => b.t1Ms - b.t0Ms - (a.t1Ms - a.t0Ms))
      const chunks: Float32Array[] = []
      for (const p of solo.slice(0, 6)) chunks.push(await this.opt.slice(p.t0Ms, p.t1Ms))
      let at = 0
      const parts = chunks.map((c) => ({ t0Ms: at, t1Ms: (at += c.length / 16) }))
      const pcm = cutSample(concat(chunks), parts, SAMPLE_MS)
      const score = pcm.length / 16
      if (score < Math.max(1500, (known?.score ?? 0) + 500)) continue
      const sample = { id, pcm, score }
      this.samples = [...this.samples.filter((s) => s.id !== id), sample]
      this.opt.onSample(sample)
    }
  }

  dispose(): void {
    this.model.dispose()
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
