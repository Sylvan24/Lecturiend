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
 * CPU threads for models on the GPU, where only small operations run on the CPU. The library default uses many
 * threads for them: 7.0 s of CPU time per 30 s of audio, compared to 2.75 s with two threads, which is also slightly
 * faster.
 */
const GPU_HOST_THREADS = 2

export const cpuDevice = async (): Promise<BackendInfo | undefined> =>
  (await getAvailableBackendsAsync()).find((d) => d.deviceType === 'cpu')

/** Silence inserted at a pause: look-ahead of the encoder plus the largest usual delay of a word. */
const SETTLE_MS = 720

/** Cache-aware streaming recognizer. Output is append-only; emitted words are never revised. */
export class StreamRecognizer {
  private stream: Stream | null = null
  private seen = 0
  /** Audio received by the stream, including inserted silence. */
  private fedMs = 0
  /** Session time minus stream time, from the given stream position on. Changes where silence is inserted or omitted. */
  private shifts: { from: number; by: number }[] = []
  /** Session time of all audio received. */
  private atMs = 0
  /** Inserted silence that has not been balanced by omitted silence. */
  private creditMs = 0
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
    // Look-ahead of 3 frames (320 ms steps) on a GPU; 6 frames (560 ms) reduce the load on a processor.
    return new StreamRecognizer(model, session, language(lang).stream, gpu ? 3 : 6)
  }

  /** Recognizes a complete section of audio outside the stream. */
  async whole(pcm: Float32Array, offsetMs: number): Promise<Tok[]> {
    const r = await this.session.run(pcm, {
      language: this.lang,
      timestamps: 'token',
      vocabulary: this.vocabulary.length ? this.vocabulary : undefined
    })
    return r.tokens.map((t) => ({ text: t.text, t0: offsetMs + t.t0Ms, t1: offsetMs + t.t1Ms, p: t.p }))
  }

  /** Smallest amount of audio that advances the encoder. */
  get stepMs(): number {
    return (this.right + 1) * 80
  }

  get active(): boolean {
    return this.stream !== null
  }

  get ageMs(): number {
    return this.fedMs
  }

  /** Session time up to which speech has been converted to tokens. */
  get decodedMs(): number {
    return this.atMs - this.stepMs
  }

  async begin(baseMs: number): Promise<void> {
    this.stream = await this.session.stream({
      language: this.lang,
      timestamps: 'token',
      vocabulary: this.vocabulary.length ? this.vocabulary : undefined,
      family: { kind: 'parakeet', attContextRight: this.right }
    })
    this.seen = 0
    this.shifts = [{ from: 0, by: baseMs }]
    this.atMs = baseMs
    this.fedMs = 0
    this.creditMs = 0
  }

  /**
   * Obtains the last words of a sentence as soon as the speaker pauses. The encoder needs audio that follows a word, and
   * words are emitted with a delay, so they would otherwise appear about one second later. The silence that is certain
   * to follow is inserted in advance; the same amount of real silence is omitted afterwards by `skip`.
   * @param background recent audio without speech, repeated as silence. After digital silence, the model omits more
   *   of the full stops that it usually writes when the next sentence begins.
   */
  async settle(background: Float32Array): Promise<Tok[]> {
    if (!this.stream) return []
    const pad = Math.ceil((SETTLE_MS + this.fedMs) / this.stepMs) * this.stepMs - this.fedMs
    this.fedMs += pad
    this.creditMs = pad
    const quiet = new Float32Array(pad * 16)
    for (let i = 0; i < quiet.length; i++) quiet[i] = background[i % background.length]
    const u = await this.stream.feed(quiet)
    this.shift()
    return u.resultChanged ? this.take() : []
  }

  /** Accounts for silence that is not passed to the recognizer. Returns false if it has to be passed. */
  skip(ms: number): boolean {
    if (ms > this.creditMs) return false
    this.creditMs -= ms
    this.atMs += ms
    this.shift()
    return true
  }

  /** Inserted silence has not been balanced yet, so further silence may still be omitted. */
  get holding(): boolean {
    return this.creditMs > 0
  }

  private shift(): void {
    const by = this.atMs - this.fedMs
    const last = this.shifts[this.shifts.length - 1]
    if (last.from === this.fedMs) last.by = by
    else this.shifts.push({ from: this.fedMs, by })
  }

  /** Session time of a position in the stream. Inserted silence belongs to the moment of its insertion. */
  private sessionMs(t: number): number {
    const i = this.shifts.findLastIndex((x) => x.from <= t)
    const next = this.shifts[i + 1]
    return next ? Math.min(t + this.shifts[i].by, next.from + next.by) : t + this.shifts[i].by
  }

  async feed(pcm: Float32Array): Promise<Tok[]> {
    if (!this.stream) return []
    this.fedMs += pcm.length / 16
    this.atMs += pcm.length / 16
    this.creditMs = 0
    const u = await this.stream.feed(pcm)
    return u.resultChanged ? this.take() : []
  }

  /** Flushes the look-ahead and closes the stream. */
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
    return fresh.map((t) => ({ text: t.text, t0: this.sessionMs(t.t0Ms), t1: this.sessionMs(t.t1Ms), p: t.p }))
  }

  dispose(): void {
    this.stream?.reset()
    this.stream = null
    this.model.dispose()
  }
}

/** Offline recognizer that decodes each finished sentence again with full context. */
export class Refiner {
  vocabulary: string[] = []
  /** Number of runs, computing time and amount of audio, for benchmarks. */
  readonly work = { calls: 0, ms: 0, audioMs: 0 }
  /** Whether the model accepts glossary terms directly. */
  readonly takesTerms: boolean

  private constructor(
    private readonly model: TranscribeModel,
    private session: Session,
    private readonly nThreads: number,
    private readonly lang: string | null
  ) {
    // Qwen accepts terms as a prompt but then also writes them where they were not spoken. Cohere, which provides
    // word timestamps as well, verifies them against the audio.
    this.takesTerms = model.supports('vocabulary') && this.timesWords
  }

  static async load(path: string, gpu: BackendInfo | null, lang: string, threads: number): Promise<Refiner> {
    const model = await TranscribeModel.load(path, { device: gpu ?? (await cpuDevice()) })
    const nThreads = gpu ? GPU_HOST_THREADS : threads
    const r = new Refiner(model, model.createSession({ nThreads }), nThreads, language(lang).asr)
    await r.run(new Float32Array(16000)) // compiles the GPU pipelines before the first sentence
    return r
  }

  /** Clears all state of the previous recording. The weights remain loaded. */
  renew(): void {
    this.session.dispose()
    this.session = this.model.createSession({ nThreads: this.nThreads })
  }

  async run(pcm: Float32Array): Promise<string> {
    return (await this.hear(pcm)).text
  }

  /**
   * Text and the log-odds that it ends with a complete sentence, or null if unknown. The model writes a full stop after
   * almost any audio section, but with less certainty if the speaker has only paused.
   */
  async hear(pcm: Float32Array): Promise<{ text: string; complete: number | null }> {
    const began = performance.now()
    const r = await this.session.run(pcm, {
      language: this.lang ?? undefined,
      timestamps: 'none',
      vocabulary: this.takesTerms && this.vocabulary.length ? this.vocabulary : undefined
    })
    this.work.calls++
    this.work.ms += performance.now() - began
    this.work.audioMs += pcm.length / 16
    const p = r.tokens[r.tokens.length - 1]?.p
    return { text: widePunctuation(r.text.trim()), complete: p === undefined ? null : Math.log(Math.max(p, 1e-7) / Math.max(1 - p, 1e-7)) }
  }

  /**
   * Text with word timestamps for a batch of segments; only for models that provide them. `partial`: the model stopped
   * before the end, for example because it began to repeat itself.
   */
  async runTimed(pcm: Float32Array[]): Promise<{ text: string; words: { text: string; t0Ms: number; t1Ms: number }[]; partial?: boolean }[]> {
    const items = await this.session.runBatch(pcm, {
      language: this.lang ?? undefined,
      timestamps: 'word',
      vocabulary: this.takesTerms && this.vocabulary.length ? this.vocabulary : undefined
    })
    return items.map((x) => {
      const r = x.ok ? x.result : x.error.partialResult
      if (!r) throw (x as { error: Error }).error
      return { text: widePunctuation(r.text.trim()), words: r.words, ...(x.ok ? {} : { partial: true }) }
    })
  }

  /** Text for a batch of segments; empty where the model failed, for example due to endless repetition. */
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
 * Gain applied to the input of voice activity detection only. Without it, speech far from the microphone was missed:
 * 15 % of the words in one meeting, compared to 4 % with the gain.
 */
const VAD_GAIN = 8

/** Voice activity detection based on Silero VAD with start and stop hysteresis. */
export class Vad {
  /** Clear speech; its end marks pauses between sentences. */
  speech = false
  silenceMs = 0
  /**
   * Possible speech, including distant speakers. It activates the recognizer: with the strict threshold above, 6 % of
   * the words were missed in meetings recorded from a distance, compared to 3 % with this one.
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

  /** Speech probability for every 32 ms block. Processing many blocks at once requires far fewer calls. */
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
