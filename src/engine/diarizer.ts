import { TranscribeModel, type BackendInfo } from 'transcribe-cpp'
import { cpuDevice } from './recognizer'
import { DEFAULT_TRACKER, SpeakerTracker, type SpeakerSample, type Turn } from './speakers'
import { Voiceprint } from './voiceprint'

/**
 * New audio per step and the preceding audio repeated with it. Longer steps reduce the computing cost but increase
 * the delay.
 */
const CPU = { hopMs: 10_000, contextMs: 3000 }
const GPU = { hopMs: 5000, contextMs: 8000 }
/** Step length for files, where delay is irrelevant. The model also detects more speakers in long blocks. */
const FILE = { hopMs: 60_000, contextMs: 3000 }
/** Retention time of turns in live sessions. For files, captions may be created much later than the turns. */
const KEEP_MS = 120_000

export interface DiarizerOptions {
  modelPath: string
  /** Optional model for voice comparison. */
  voicePath: string | null
  gpu: BackendInfo | null
  threads: number
  /** Complete recording: use long steps. */
  file: boolean
  startMs: number
  /** Voices known from before a restart, or enrolled by the user. */
  voices: SpeakerSample[]
  /** Reads earlier audio of this recording. */
  slice(t0Ms: number, t1Ms: number): Promise<Float32Array>
  onSample(s: SpeakerSample): void
  onMerge(from: number, into: number): void
}

/**
 * Determines who spoke when, in session time. The native streaming mode of the model is not used: it requires 1.8 CPU
 * cores instead of a few percent of one, and it assigned the identities of absent speakers to new ones. See
 * docs/RESEARCH.md.
 */
export class Diarizer {
  /** All audio before this time has been attributed. */
  throughMs: number
  private known: Turn[] = []
  private endMs: number
  private speech = false
  private readonly step: typeof CPU

  private constructor(
    private readonly model: TranscribeModel,
    private readonly tracker: SpeakerTracker,
    private readonly opt: DiarizerOptions,
    private readonly print: Voiceprint | null
  ) {
    this.throughMs = this.endMs = opt.startMs
    this.step = opt.file ? FILE : opt.gpu ? GPU : CPU
  }

  static async load(opt: DiarizerOptions): Promise<Diarizer> {
    const model = await TranscribeModel.load(opt.modelPath, { device: opt.gpu ?? (await cpuDevice()) })
    const session = model.createDiarizeSession({ nThreads: opt.gpu ? 2 : opt.threads })
    const print = opt.voicePath ? new Voiceprint(opt.voicePath) : null
    const tracker = new SpeakerTracker((p) => session.run(p), {
      onSample: opt.onSample,
      onMerge: opt.onMerge,
      embed: print ? (pcm) => print.embed(pcm) : null
    }, { ...DEFAULT_TRACKER, check: opt.file })
    tracker.seed(opt.voices)
    return new Diarizer(model, tracker, opt, print)
  }

  /** Turns in session time. Speaker 0 is a voice that could not be identified. */
  get turns(): Turn[] {
    return this.known.map((t) => ({ ...t, speakerId: this.tracker.current(t.speakerId) }))
  }

  /** Resolves a speaker number after merges. */
  current(id: number): number {
    return this.tracker.current(id)
  }

  /** Null without a voice model or if the audio is too short. */
  voiceprint(pcm: Float32Array): Float32Array | null {
    return this.print && pcm.length >= 8000 ? this.print.embed(pcm) : null
  }

  /** Notifies the diarizer of `ms` of new audio. Returns true if new turns are available. */
  async advance(ms: number, speech: boolean): Promise<boolean> {
    this.endMs += ms
    this.speech ||= speech
    if (this.endMs - this.throughMs < this.step.hopMs) return false
    await this.flush()
    return true
  }

  /** Attributes all audio received so far, for example at a pause. */
  async flush(): Promise<void> {
    const fresh = this.throughMs
    const end = this.endMs
    if (this.speech && end > fresh) {
      const from = Math.max(0, fresh - this.step.contextMs)
      const turns = await this.tracker.track(await this.opt.slice(from, end), from, fresh)
      this.known = [...this.known.filter((t) => this.opt.file || t.t1Ms > end - KEEP_MS), ...turns]
    }
    this.speech = false
    this.throughMs = end
  }

  dispose(): void {
    this.model.dispose()
  }
}

/** Speaker of a caption; 0 if speech was detected but could not be attributed. */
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
