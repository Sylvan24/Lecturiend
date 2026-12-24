import {
  getAvailableBackendsAsync,
  TranscribeModel,
  type BackendInfo,
  type Session,
  type Stream,
  type VadSession
} from 'transcribe-cpp'
import { language } from '../shared/languages'
import type { Tok } from './segmenter'
import { widePunctuation } from './text'

export async function findGpu(uuid: string | null): Promise<BackendInfo | null> {
  if (!uuid) return null
  const all = await getAvailableBackendsAsync()
  return all.find((d) => d.deviceUuid === uuid) ?? all.find((d) => d.deviceType === 'gpu') ?? null
}

/**
 * With the model on the GPU only small steps run on the CPU. The library default
 * wakes many threads for them: 7.0 s of CPU time per 30 s of audio, against
 * 2.75 s with two threads, which is also slightly faster.
 */
const GPU_HOST_THREADS = 2

export const cpuDevice = async (): Promise<BackendInfo | undefined> =>
  (await getAvailableBackendsAsync()).find((d) => d.deviceType === 'cpu')

/** Cache-aware streaming recogniser. Output only ever grows; words are never taken back. */
export class StreamRecognizer {
  private stream: Stream | null = null
  private seen = 0
  private baseMs = 0
  private fedMs = 0
  vocabulary: string[] = []

  private constructor(
    private readonly model: TranscribeModel,
    private readonly session: Session,
    private readonly lang: string,
    private readonly right: number
  ) {}

  static async load(path: string, gpu: BackendInfo | null, lang: string, threads: number): Promise<StreamRecognizer> {
    const model = await TranscribeModel.load(path, { device: gpu ?? (await cpuDevice()) })
    const session = model.createSession({ nThreads: gpu ? GPU_HOST_THREADS : threads })
    // 3 frames of look-ahead (320 ms steps) on GPU; 6 (560 ms) costs less CPU.
    return new StreamRecognizer(model, session, language(lang).stream, gpu ? 3 : 6)
  }

  /** Hear a complete piece of audio at once, outside any stream. */
  async whole(pcm: Float32Array, offsetMs: number): Promise<Tok[]> {
    const r = await this.session.run(pcm, {
      language: this.lang,
      timestamps: 'token',
      vocabulary: this.vocabulary.length ? this.vocabulary : undefined
    })
    return r.tokens.map((t) => ({ text: t.text, t0: offsetMs + t.t0Ms, t1: offsetMs + t.t1Ms, p: t.p }))
  }

  /** Smallest amount of audio that makes the encoder advance. */
  get stepMs(): number {
    return (this.right + 1) * 80
  }

  get active(): boolean {
    return this.stream !== null
  }

  get ageMs(): number {
    return this.fedMs
  }

  /** Session time up to which speech has been turned into tokens. */
  get decodedMs(): number {
    return this.baseMs + Math.max(0, this.fedMs - this.stepMs)
  }

  async begin(baseMs: number): Promise<void> {
    this.stream = await this.session.stream({
      language: this.lang,
      timestamps: 'token',
      vocabulary: this.vocabulary.length ? this.vocabulary : undefined,
      family: { kind: 'parakeet', attContextRight: this.right }
    })
    this.seen = 0
    this.baseMs = baseMs
    this.fedMs = 0
  }

  async feed(pcm: Float32Array): Promise<Tok[]> {
    if (!this.stream) return []
    this.fedMs += pcm.length / 16
    const u = await this.stream.feed(pcm)
    return u.resultChanged ? this.take() : []
  }

  /** Flush the look-ahead and close the stream. */
  async end(): Promise<Tok[]> {
    if (!this.stream) return []
    await this.stream.finalize()
    const t = this.take()
    this.stream.reset()
    this.stream = null
    return t
  }

  private take(): Tok[] {
    const all = this.stream!.snapshot.tokens
    const fresh = all.slice(this.seen)
    this.seen = all.length
    return fresh.map((t) => ({ text: t.text, t0: this.baseMs + t.t0Ms, t1: this.baseMs + t.t1Ms, p: t.p }))
  }

  dispose(): void {
    this.stream?.reset()
    this.stream = null
    this.model.dispose()
  }
}

/** Offline recogniser that decodes each finished sentence again with full context. */
export class Refiner {
  vocabulary: string[] = []
  /** Runs, computing time and audio heard, for benchmarks. */
  readonly work = { calls: 0, ms: 0, audioMs: 0 }
  /** Whether the model itself can be given terms. */
  readonly takesTerms: boolean

  private constructor(
    private readonly model: TranscribeModel,
    private session: Session,
    private readonly nThreads: number,
    private readonly lang: string | null
  ) {
    // Qwen takes terms as a prompt and then writes them where nobody said them. Cohere, which also knows word times, checks them.
    this.takesTerms = model.supports('vocabulary') && this.timesWords
  }

  static async load(path: string, gpu: BackendInfo | null, lang: string, threads: number): Promise<Refiner> {
    const model = await TranscribeModel.load(path, { device: gpu ?? (await cpuDevice()) })
    const nThreads = gpu ? GPU_HOST_THREADS : threads
    const r = new Refiner(model, model.createSession({ nThreads }), nThreads, language(lang).asr)
    await r.run(new Float32Array(16000)) // compile GPU pipelines before the first sentence
    return r
  }

  /** Forget what the last recording left behind. The weights stay in memory. */
  renew(): void {
    this.session.dispose()
    this.session = this.model.createSession({ nThreads: this.nThreads })
  }

  async run(pcm: Float32Array): Promise<string> {
    const began = performance.now()
    const r = await this.session.run(pcm, {
      language: this.lang ?? undefined,
      timestamps: 'none',
      vocabulary: this.takesTerms && this.vocabulary.length ? this.vocabulary : undefined
    })
    this.work.calls++
    this.work.ms += performance.now() - began
    this.work.audioMs += pcm.length / 16
    return widePunctuation(r.text.trim())
  }

  /** Text with the time of every word, for several pieces at once; only for models that know word times. */
  async runTimed(pcm: Float32Array[]): Promise<{ text: string; words: { text: string; t0Ms: number; t1Ms: number }[] }[]> {
    const items = await this.session.runBatch(pcm, {
      language: this.lang ?? undefined,
      timestamps: 'word',
      vocabulary: this.takesTerms && this.vocabulary.length ? this.vocabulary : undefined
    })
    return items.map((x) => {
      if (!x.ok) throw x.error
      return { text: widePunctuation(x.result.text.trim()), words: x.result.words }
    })
  }

  /** Text of several pieces at once; empty where the model failed, for example by repeating itself until its text was full. */
  async runMany(pcm: Float32Array[]): Promise<string[]> {
    const items = await this.session.runBatch(pcm, { language: this.lang ?? undefined, timestamps: 'none' })
    return items.map((x) => (x.ok ? widePunctuation(x.result.text.trim()) : ''))
  }

  get timesWords(): boolean {
    return ['word', 'token'].includes(this.model.capabilities.maxTimestampKind)
  }

  dispose(): void {
    this.model.dispose()
  }
}

/**
 * Voice activity detection hears an amplified copy. At its own level it slept through whole
 * sentences of people far from the microphone: 15 % of the words in one meeting, 4 % with this.
 */
const VAD_GAIN = 8

/** Voice activity tracker built on Silero VAD with start/stop hysteresis. */
export class Vad {
  /** Somebody speaks clearly; its end marks pauses between sentences. */
  speech = false
  silenceMs = 0
  /**
   * Somebody may be speaking, perhaps far away. This wakes the recogniser: with
   * the stricter test above it slept through 6 % of the words in meetings
   * recorded from a distance, with this one through 3 %.
   */
  near = false
  private speechMs = 0
  private nearMs = 0
  private quietMs = 0

  private constructor(
    private readonly model: TranscribeModel,
    private readonly session: VadSession
  ) {}

  static async load(path: string): Promise<Vad> {
    const model = await TranscribeModel.load(path, { device: await cpuDevice() })
    return new Vad(model, model.createVadSession({ nThreads: 1 }))
  }

  async feed(pcm: Float32Array): Promise<void> {
    for (const p of await this.scan(pcm)) this.update(p)
  }

  /** Probability of speech for every block of 32 ms. Many blocks at once cost far fewer calls. */
  async scan(pcm: Float32Array): Promise<ArrayLike<number> & Iterable<number>> {
    return (await this.session.streamFeed(pcm.map((v) => Math.max(-1, Math.min(1, v * VAD_GAIN))))).probs
  }

  update(p: number): void {
    if (p >= (this.near ? 0.12 : 0.2)) {
      this.nearMs += 32
      this.quietMs = 0
      if (this.nearMs >= 64) this.near = true
    } else {
      this.nearMs = 0
      this.quietMs += 32
      if (this.quietMs >= 160) this.near = false
    }
    if (p >= (this.speech ? 0.3 : 0.45)) {
      this.speechMs += 32
      this.silenceMs = 0
      if (this.speechMs >= 64) this.speech = true
    } else {
      this.silenceMs += 32
      this.speechMs = 0
      if (this.silenceMs >= 160) this.speech = false
    }
  }

  dispose(): void {
    this.model.dispose()
  }
}
