import { initialize, type BackendInfo } from 'transcribe-cpp'
import type { EngineEvent, EngineStart, ErrorCode, GlossaryTerm, Segment } from '../shared/types'
import { AudioHistory } from './audio'
import { Diarizer, speakerOf } from './diarizer'
import { recheckSpeakers } from './recheck'
import { backendOf, deviceOf, findGpu, GPU_HOST_THREADS, Refiner, StreamRecognizer, Vad, type Hearing } from './recognizer'
import { RecordingReader, toFloat } from './recording'
import { innerClauseEnds, lastInnerSentenceEnd, locateBoundary, missedWords, Segmenter, spokenMs, type Cut, type Tok } from './segmenter'
import { numberTerms } from './numbers'
import { agreedWords, chooseTranscript, CLAUSE_END, continueText, credible, distance, distinctive, dropOpenWord, extendsText, foreignLetters, maskTail, missingTail, matchTerms, restoreTerms, SENTENCE_END, sentenceBorder, stripFillers, units, wholeWords, withBeginning, withoutRepeated, type Evidence } from './text'
import { Translator, type TranslateRequest, type Turn } from './translator'
import { risksOf } from './verify'

const VAD_BLOCK = 512
/** Duration of silence after which the recognizer is suspended. */
const SLEEP_AFTER_MS = 1500
/** Silence that is treated as a pause. */
const PAUSE_FROM_MS = 224
/** Audio after the last word that belongs to the caption. */
const CLOSING_MS = 200
/** The recognizer may emit the first word after a pause this long before the detector reports speech. */
const ONSET_MS = 120
/** Audio replayed when speech resumes, so that the first syllable is not lost. */
const PREROLL_MS = 480
/** Speech without any word from the stream after which the second pass examines it. */
const UNHEARD_MS = 1200
/** The same without a pause. */
const UNHEARD_MAX_MS = 8000
/** A stream older than the soft limit is renewed at the next pause; beyond the hard limit, at any cut. */
const RENEW_SOFT_MS = 120_000
const RENEW_HARD_MS = 300_000
/** Beyond this size, additional vocabulary reduces accuracy. */
const MAX_VOCABULARY = 120
/**
 * Transducer tokens are emitted after the corresponding sound. Measured on 35 sentence starts: median 410 ms, 5th to
 * 95th percentile 119 to 814 ms.
 */
const TOKEN_DELAY_MS = 400
const TOKEN_DELAY_MAX_MS = 850
/**
 * Expected distance of a border from the next token. Slightly more than the usual delay: a word that is heard twice can be removed
 * (`withoutRepeated`), whereas a word that has lost its beginning is recognized incorrectly.
 */
const BORDER_MS = 500
/** Number of words the stream has missed behind a border from which the audio is divided directly after the last word before it. */
const MISSED_WORDS = 2
/** Length of unfinished speech from which it is probed for a sentence end, and the probing interval. */
const PROBE_FROM_MS = 4500
const PROBE_EVERY_MS = 4000
const PROBE_EVERY_ECO_MS = 8000
/**
 * Length of a caption from which it may also end at a comma of the second pass, the minimum length of its part before the comma,
 * and the length at which it ends in any case. Two thirds of the sentences longer than 12 s end within 16 s.
 */
const LONG_MS = 10_000
const CLAUSE_MS = 3500
const LONG_MAX_MS = 16_000
/** Audio after the start of a pause that a second pass must have heard to serve as the assessment of this pause. */
const ASSESS_MS = 120
/**
 * About one probe in three finds a sentence end in lectures, but fewer than one in twenty in Chinese meetings. While
 * the recent success rate is below this value, only one probe in four is executed.
 */
const PROBE_WORTH = 0.1
const PROBE_SKIP = 3
/** Maximum computing time per second of audio at which a processor still runs probes. */
const PROBE_LOAD_MAX = 0.2
/** Backlog beyond which optional work is dropped until recognition has caught up. */
const SHED_MS = 8000
/**
 * Live translation pauses for this multiple of its last computing time. On a processor it competes with recognition
 * and may use at most half of the time.
 */
const REST_GPU = 0
const REST_CPU = 1
const REST_ECO = 2
/**
 * Number of new words that triggers a live translation; two are sufficient at a comma or a pause. Translating after
 * every word multiplies the energy consumption and mostly rewrites text that is still uncertain.
 */
const LIVE_WORDS_GPU = 2
const LIVE_WORDS_CPU = 3
/** Reduced trigger rate for processors on battery power, where drafts are the largest part of the workload. */
const LIVE_WORDS_CPU_ECO = 7
/**
 * Share of differing words between the stream and the fast second pass above which a third model decides, if
 * available. In Chinese this applies to 40 % of the speech and achieves most of the gain of running that model on
 * everything.
 */
const DOUBT = 0.2
/**
 * Mean token probability from which the second pass is right although the stream differs. Asking the third model only below it
 * saves a fifth of its calls without a loss of accuracy.
 */
const CERTAIN = 0.96
/** Maximum computing time per second of audio for the third model. */
const DOUBT_LOAD_MAX = 0.3
/** Duration of silence after which the open sentence is translated as if it were complete. */
const SPECULATE_MS = 200
/**
 * Silence in milliseconds that ends a caption, by the log-odds of a complete sentence reported by the second pass, with
 * linear interpolation. About half of the pauses of 0.6 to 3 s are within a sentence, for example while a lecturer writes on the
 * board, and the text before such a pause often looks complete. An uncertain caption therefore remains open, with its full
 * translation on display, until the second pass hears both sides of the pause together.
 */
const PAUSE: Record<string, [odds: number, ms: number][]> = { en: [[4, 3500], [8, 1800], [10, 700], [12, 288]], zh: [[0, 3500], [3, 1600], [5, 800], [8, 300]] }
/** Log-odds from which a few words after the pause are sufficient reason to look for the sentence end. */
const PROMISING: Record<string, number> = { en: 2, zh: 1 }
/** Silence after which a sentence that may be complete is translated in full. */
const PROMISING_MS = 640
/** A caption that has been heard is heard again at the beginning of a pause only if this much speech is new, otherwise when the pause lasts. */
const REHEAR_MS = 1500
/** Silence during which the assessment of the second pass is awaited before the constant pause applies. */
const AWAIT_MS = 1600
/** Maximum computing time of a second pass that starts at the beginning of a pause. Slower ones start later. */
const EARLY_MAX_MS = 600
const EARLY_LATE_MS = 480
/** Words after a pause that confirm the end of a sentence before it. */
const FOLLOWING_WORDS = 3
/** Minimum number of new characters written by a draft. */
const LIVE_CHARS_MIN = 6
/**
 * Maximum log-probability deficit at which the displayed wording is retained, equivalent to half the probability of
 * the best one. It prevents the text from alternating between equally good wordings. The translator applies a higher limit to
 * the part that has already been read.
 */
const SLACK = 0.7
/** A sentence whose least certain word reaches this probability is usually correct. */
const SURE = 0.91
/**
 * Threshold for processors that exceed REFINE_LOAD_MAX: only the least certain 30 % of the audio are refined, with
 * 6.7 % word errors compared to 9.6 % without refinement.
 */
const SURE_SLOW = 0.86
/** Maximum share of speaking time that refinement may use on a processor before sentences are skipped. */
const REFINE_LOAD_MAX = 0.4
/** Recognition backlog beyond which live translation is suspended on a processor. */
const CPU_LIVE_LAG_MS = 1000
/** The translation context grows to this number of sentences and is then reduced to the most recent ones. */
const CONTEXT_MAX = 16
const CONTEXT_KEEP = 4
const CONTEXT_MAX_CHARS = 5000
/** If more finished sentences than this are waiting, the newest one is translated first. */
const TRANSLATE_NEWEST_FROM = 4
/** Polling intervals for new audio during speech, during silence, and while recording is paused. */
const POLL_MS = { speech: 40, quiet: 80, paused: 250 }
const PAUSED_AFTER_MS = 1000
/** Age up to which the speakers of captions are corrected retroactively. */
const RELABEL_MS = 60_000
/** Number of consecutive audio blocks on which recognition may fail. */
const FAILURES_MAX = 3
/** Duration of a continuous backlog after which the computer is considered too slow. */
const SLOW_AFTER_MS = 40_000

interface Live {
  id: number
  src: string
  /** Text of the previous attempt. */
  translated: string
  hypothesis: string
  /** Displayed translation: the beginning of `hypothesis` without its least reliable end. */
  shown: string
  /** Part of the display that two consecutive attempts agree on. It consists of whole words. */
  stable: string
  /** Truncated drafts only: number of characters that may be displayed. */
  cut: number | null
  /** The speaker has paused, and the translation covers everything said so far. */
  whole: boolean
}
interface Translation {
  tgt: string
  /** No contradiction to the source has been found. */
  sound: boolean
}

/** Input of a translation. */
type Material = Required<Pick<TranslateRequest, 'text' | 'background' | 'history' | 'terms'>>

const newLive = (id: number): Live => ({ id, src: '', translated: '', hypothesis: '', shown: '', stable: '', cut: null, whole: false })

/** Piecewise linear function through the given points, constant outside of them. */
export function interpolate(points: [number, number][], x: number): number {
  const i = points.findIndex(([at]) => x < at)
  if (i <= 0) return points[i === 0 ? 0 : points.length - 1][1]
  const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]]
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface Early {
  id: number
  /** Start of the pause. */
  pause: number
  /** Null while the second pass is running. */
  text: string | null
  /** Log-odds of a complete sentence. */
  complete: number | null
}

/** Latest second pass over the open caption. */
interface Heard {
  id: number
  /** Position up to which it has heard the recording. */
  to: number
  text: string
  complete: number | null
  /** Number of tokens of the stream with which the text was last compared. */
  compared: number
  audioMs: number
  /** Text of the caption as it was heard together with the previous one, from which it was then divided. */
  beginning?: string
}

interface Pending {
  /** Text of the stream, with which the result of the second pass is compared. */
  stream: string
  /** Start of the pause that ended the caption. */
  pause?: number
  segment: Segment
  /** Text of the previous caption, and the beginning of this one as heard together with it. */
  before?: string
  beginning?: string
  /** Last translation of the open caption. `segment.tgt` contains the part of it that is displayed. */
  draft?: string
  /** Position in the recording at which the second pass starts, or null if it does not run. */
  refineFrom: number | null
  /** Position in the recording at which the sentence starts. */
  from: number
  /** The third model has been consulted or is not required. */
  settled: boolean
  refined: string | null
  /** Probability of the least certain word in the streaming text. */
  sure: number
  endedAt: number
}

/** Counters of speculative and repeated work. They show whether it pays off and are written to the log as numbers only. */
export interface Effort {
  /** Captions by the reason of their end. */
  cuts: Record<Cut['reason'], number>
  /** Searches for a sentence end within unfinished speech, and successful ones. */
  probes: number
  probeHits: number
  /** Second passes during a pause, and results that became final text. */
  early: number
  earlyUsed: number
  /** Second passes avoided, because an earlier one had already heard the same speech. */
  reused: number
  /** Audio in milliseconds heard by the second pass whose result was discarded. */
  wastedMs: number
  /** Requests for unfinished sentences, those cancelled, and the computing time of the latter. */
  drafts: number
  /** Captions that only the second pass has recognized. */
  unheard: number
  draftsCancelled: number
  cancelledMs: number
  /** Translations of sentences that were probably complete, and those that became final. */
  guesses: number
  guessesUsed: number
  /** Translations that contradicted their source, and those replaced by a better one. */
  doubts: number
  corrected: number
}
const newEffort = (): Effort => ({
  cuts: { sentence: 0, pause: 0, length: 0, flush: 0, probe: 0 }, probes: 0, probeHits: 0, early: 0, earlyUsed: 0, reused: 0, wastedMs: 0,
  drafts: 0, draftsCancelled: 0, cancelledMs: 0, guesses: 0, guessesUsed: 0, doubts: 0, corrected: 0, unheard: 0
})

/** Course of one caption, for benchmarks. Times are positions in the recording at the moment of each step. */
export interface Course {
  id: number
  reason: Cut['reason']
  /** End of the audio section, and silence at the time of the cut. */
  endMs: number
  silenceMs: number
  cutMs: number
  refinedMs?: number
  doneMs?: number
  /** The refined text and the translation had been computed before the cut. */
  early?: boolean
  guess?: boolean
}
const COURSES = 200

class EngineError extends Error {
  constructor(
    readonly code: ErrorCode,
    detail: string
  ) {
    super(detail)
  }
}

const coded = <T>(code: ErrorCode, p: Promise<T>): Promise<T> =>
  p.catch((e: Error) => {
    throw new EngineError(code, e.message)
  })

/**
 * Live processing pipeline.
 *
 *   recording -> VAD -> streaming ASR -> segmenter -> refiner -> translator
 *      |                    |                                      ^
 *      |                    +--------- live translation -----------+
 *      +-> speakers
 *
 * The engine follows a recording that is written by another process. Recognition, refinement, translation and speaker
 * tracking are independent loops: a slow stage delays its own output but never the stages before it, and pending work
 * occupies disk space rather than memory.
 */
export class Engine {
  protected cfg!: EngineStart
  protected reader!: RecordingReader
  protected vad!: Vad
  protected asr!: StreamRecognizer
  protected refiner: Refiner | null = null
  protected mt: Translator | null = null
  protected diarizer: Diarizer | null = null
  protected history = new AudioHistory(90)
  protected segmenter = new Segmenter()

  protected lagMs = 0
  protected starting: Promise<void> | null = null
  protected following: Promise<void> | null = null
  protected vadRest = new Float32Array(0)
  protected asrRest: Float32Array[] = []
  protected asrRestMs = 0
  /** Session time at which the present pause began, or null during speech. */
  protected pauseAt: number | null = null
  /** Speech since the last word that the stream has recognized. */
  protected unheard: { from: number; ms: number } | null = null
  /** Start of the open caption if it begins with such speech. */
  protected unheardFrom: number | null = null
  /** Session time at which the speaker continued for the first time after the previous caption, unless it is before its end. */
  protected resumedAt = 0
  /** Words of the previous caption that the recognizer has not emitted yet. They must not begin the next caption. */
  protected late: string[] | null = null

  protected toRefine: Pending[] = []
  protected refining = false
  /** Computing time per second of refined audio. */
  protected refineLoad = 0
  protected vocabulary: string[] = []
  protected lastProbe = 0
  protected toTranslate: Pending[] = []
  protected translating = false
  protected liveAbort: AbortController | null = null
  protected live = newLive(0)
  /** Complete translation of an open sentence, produced during the pause after it. `key` contains everything it depends on. */
  protected guess: { id: number; key: string; result: Promise<Translation | null> } | null = null
  /**
   * Second pass over an open sentence, produced during the pause after it. The streaming recognizer emits the last words
   * about one second later than they are spoken, so its text is usually incomplete at this time.
   */
  protected early: Early | null = null
  /** Kept until the stream has reached the end of this text, because it may contain boundaries that the stream does not mark. */
  protected heard: Heard | null = null
  /** The last pause for which the second pass was started. */
  protected heardPause: number | null = null
  protected earlyMs = 0
  /** Resolves disagreements between the other two models. */
  protected judge: Refiner | null = null
  protected judgeLoad = 0
  /** Exponential average of successful probes, and the number of probes skipped since the last one. */
  protected probeYield = 0.35
  protected probesSkipped = 0
  protected liveAgain = 0
  /** Characters of translation per character of source text, learned from finished captions. */
  protected growth = 0
  protected onGpu = false
  protected refineOnGpu = false
  protected readonly effort = newEffort()
  readonly courses: Course[] = []
  protected conversation: (Turn & { id: number })[] = []
  protected unlabelled: Segment[] = []
  protected labelled: Segment[] = []
  /** All attributed captions, for the final verification of speakers. */
  protected captions: Segment[] = []
  protected speechAt: number[] = []
  protected tracking = false
  protected speakersFlushed: (() => void) | null = null

  protected nextId = 1
  protected lastCutEnd = 0
  /** Text of the last finished caption, whose last word may be audible at the start of the open one. */
  protected before = ''
  /** The recording is complete, so quality takes precedence over latency. */
  protected finishing = false
  private ending: Promise<void> | null = null
  /** Graphics card of the translator, or null for the processor. */
  protected translatorCard: string | null = null
  protected heardAt = 0
  protected settling = false
  protected stopped = false
  protected speaking = false
  protected latencies: number[] = []
  protected lastStats = 0
  protected warnedSlow = false
  protected keptUpAt = performance.now()
  protected idle: (() => void)[] = []

  constructor(protected readonly emit: (e: EngineEvent) => void) {}

  start(cfg: EngineStart): Promise<void> {
    return (this.starting = this.load(cfg))
  }

  protected async load(cfg: EngineStart): Promise<void> {
    this.cfg = cfg
    this.nextId = cfg.firstSegmentId
    this.emit({ type: 'state', state: 'loading' })
    try {
      // Without a model on a graphics card, its drivers are not loaded either. They would take time and memory and could
      // wake a card that Windows has switched off.
      if (!Object.values(cfg.devices).some(Boolean)) process.env.VK_LOADER_DRIVERS_DISABLE = '*'
      await initialize()
      const gpu = await findGpu(cfg.devices.stream)
      this.onGpu = gpu !== null
      await this.loadModels(cfg, gpu)
      this.setTerms(cfg.terms)
      this.reader = await RecordingReader.open(cfg.wavPath, cfg.startOffsetMs)
      if (this.stopped) return
      this.keptUpAt = performance.now()
      this.emit({ type: 'state', state: 'running' })
      this.announce()
      for (const segment of cfg.unfinished) {
        if (segment.spk === undefined) this.unlabelled.push(segment)
        if (!segment.done) this.resumeCaption(segment)
      }
      void this.refineLoop()
      if (cfg.models.diar) void this.followSpeakers(cfg.models.diar, gpu, cfg.threads.speakers)
      this.following = this.follow()
      // The end of this loop is the end of all captions. A rejection must be handled here, because the promise is not
      // awaited anywhere else.
      this.following.catch((e: Error) => !this.finishing && this.emit({ type: 'state', state: 'error', code: 'engine-crash', detail: e.message }))
    } catch (e) {
      const err = e as EngineError
      this.emit({ type: 'state', state: 'error', code: err.code ?? 'model-load', detail: err.message })
      await this.dispose()
    }
  }

  /** Reports the devices on which the models actually run. */
  protected announce(): void {
    const { mt, translatorCard, cfg } = this
    const threads = translatorCard ? { write: GPU_HOST_THREADS, read: GPU_HOST_THREADS } : cfg.threads
    this.emit({
      type: 'placement',
      placement: {
        stream: this.asr?.use ?? null,
        refine: this.refiner?.use ?? null,
        translate: mt?.pid ? { card: mt.via === 'cpu' ? null : translatorCard, via: backendOf(mt.via), threads: threads.write, reading: threads.read } : null,
        speechPid: process.pid,
        translatePid: mt?.pid ?? null
      }
    })
  }

  /** Captions recognized but not finished by an earlier engine. */
  protected resumeCaption(segment: Segment): void {
    this.toRefine.push({ stream: segment.src, segment, refineFrom: segment.t0, from: segment.t0, settled: false, refined: null, sure: 0, endedAt: performance.now() })
  }

  protected async loadTranslator(cfg: EngineStart, lanes = 1): Promise<void> {
    if (!cfg.models.mt || cfg.srcLang === cfg.tgtLang) return
    const mtGpu = await findGpu(cfg.devices.mt)
    this.translatorCard = mtGpu?.description ?? null
    // Initial estimate: Chinese requires fewer characters than English. The value adapts during the lecture.
    this.growth = cfg.tgtLang === 'zh' ? 0.42 : 3.6
    this.mt = new Translator({
      helperPath: cfg.helperPath,
      serverPath: cfg.llamaServerPath,
      modelPath: cfg.models.mt,
      device: deviceOf(mtGpu, cfg.cuda?.llama ?? null),
      threads: mtGpu ? { write: GPU_HOST_THREADS, read: GPU_HOST_THREADS } : cfg.threads,
      lanes: mtGpu ? lanes : 1,
      srcLang: cfg.srcLang,
      tgtLang: cfg.tgtLang,
      terse: !mtGpu,
      // The first start is reported together with the other models.
      onReady: () => this.following && this.announce(),
      onRestart: (d) => this.emit({ type: 'notice', code: 'translator-restart', detail: d }),
      onFatal: (d) => this.emit({ type: 'notice', code: 'translator-start', detail: d })
    })
  }

  protected async loadRefiner(cfg: EngineStart): Promise<void> {
    const gpu = await findGpu(cfg.devices.refine)
    this.refineOnGpu = gpu !== null
    this.refiner = await Refiner.load(cfg.models.refine!, gpu, cfg.srcLang, cfg.threads.refine)
    if (!cfg.batch && cfg.models.wording) this.judge = await Refiner.load(cfg.models.wording, gpu, cfg.srcLang, cfg.threads.refine)
  }

  protected async loadModels(cfg: EngineStart, gpu: BackendInfo | null): Promise<void> {
    await this.loadTranslator(cfg)
    const jobs: Promise<unknown>[] = [
      coded('model-load', Vad.load(cfg.models.vad)).then((v) => (this.vad = v)),
      coded('model-load', StreamRecognizer.load(cfg.models.stream, gpu, cfg.srcLang, cfg.threads.stream)).then((a) => (this.asr = a))
    ]
    if (cfg.models.refine) {
      jobs.push(coded('model-load', this.loadRefiner(cfg)))
    }
    if (this.mt && !cfg.translateLater) jobs.push(coded('translator-start', this.mt.start()))
    const results = await Promise.allSettled(jobs)
    const bad = results.find((r) => r.status === 'rejected')
    if (bad) throw (bad as PromiseRejectedResult).reason
  }

  setTerms(terms: GlossaryTerm[]): void {
    this.cfg.terms = terms
    const spoken = terms.filter((t) => !t.quiet)
    const vocab = [...new Set(spoken.map((t) => t.src.trim()).filter((s) => s.length > (/[\u3400-\u9fff]/.test(s) ? 1 : 2)))].slice(0, MAX_VOCABULARY)
    this.vocabulary = vocab
    if (this.asr) this.asr.vocabulary = vocab
    // Chinese lectures name many terms in English. Only the second pass verifies a term against the sound, so only it receives them.
    const mixed = this.cfg.srcLang === 'zh' ? [...new Set(spoken.map((t) => t.tgt.trim()).filter(distinctive))].slice(0, MAX_VOCABULARY) : []
    if (this.refiner) this.refiner.vocabulary = [...vocab, ...mixed]
  }

  /** Accumulated model workload, for benchmarks. */
  get work(): { refine: Partial<Refiner['work']>; judge: Partial<Refiner['work']>; translate: Partial<Translator['work']>; effort: Effort } {
    return { refine: { ...this.refiner?.work }, judge: { ...this.judge?.work }, translate: { ...this.mt?.work }, effort: this.effort }
  }

  setEco(eco: boolean): void {
    if (this.cfg) this.cfg.eco = eco
  }

  /** Completes the open sentence once all audio recorded so far has been read. */
  settle(): void {
    this.settling = true
  }

  /**
   * Processes the remaining recording and releases all resources. Idempotent: it is called both when the recording is
   * closed and when the recorder process exits.
   */
  finish(): Promise<void> {
    return (this.ending ??= this.end())
  }

  private async end(): Promise<void> {
    this.finishing = true
    await this.starting
    await this.following
    // The models could not be loaded, so the transcript must not be reported as complete.
    if (this.stopped) throw new Error('stopped')
    await this.dispose()
    this.emit({ type: 'state', state: 'idle' })
  }

  protected async follow(): Promise<void> {
    let failures = 0
    while (!this.stopped) {
      const last = this.finishing
      const pcm = await this.reader.next(this.lagMs > 1000 ? 640 : 160)
      this.lagMs = (await this.reader.endMs()) - this.reader.posMs
      if (!pcm.length) {
        if (last) break
        if (this.settling) {
          this.settling = false
          await this.closeSentence()
        }
        this.report()
        const paused = performance.now() - this.heardAt > PAUSED_AFTER_MS && !this.finishing
        await sleep(paused ? POLL_MS.paused : this.vad.near || this.finishing ? POLL_MS.speech : POLL_MS.quiet)
        continue
      }
      this.heardAt = performance.now()
      const f = toFloat(pcm)
      this.history.push(f)
      try {
        await this.process(f)
        failures = 0
      } catch (e) {
        // A single failure is tolerable. Repeated failures indicate a lost model or graphics device, and continuing
        // would silently skip parts of the lecture. The error ends the engine, and its successor resumes after the
        // last caption.
        if (++failures >= FAILURES_MAX) throw e
        if (failures === 1) this.emit({ type: 'notice', code: 'engine-crash', detail: (e as Error).message })
        if (this.asr.active) await this.asr.end().catch(() => {})
      }
      this.report()
      // Live text is no longer needed, so the second pass is allowed to catch up.
      while (this.finishing && this.refining && !this.stopped) await sleep(5)
    }
    if (this.stopped) return
    await this.closeSentence()
    if (this.cfg.translateLater) await this.startTranslating()
    await this.untilIdle()
  }

  protected async untilIdle(): Promise<void> {
    await new Promise<void>((r) => {
      this.idle.push(r)
      this.checkIdle()
    })
    this.lastStats = 0
    this.report()
  }

  /** All audio before this position has been converted to captions; a new engine can resume here. */
  protected get safeMs(): number {
    // Text that is not part of a caption yet would be lost in a crash, so resume before it.
    const open = this.segmenter.pending.length > 0 || this.asr.active
    return open ? this.cfg.startOffsetMs + this.lastCutEnd : this.reader.posMs
  }

  protected async closeSentence(): Promise<void> {
    await this.feedAsr(true)
    this.accept(await this.asr.end())
    while (this.unheardDue) {
      if (this.refining) await sleep(20)
      else await this.refineLoop()
    }
    for (let c = this.segmenter.flush(); c; c = this.segmenter.flush()) this.finishSentence(c)
    this.clearLive()
    if (this.tracking) await new Promise<void>((r) => (this.speakersFlushed = r))
  }

  /** Recognition is complete and its memory has been released; translate all pending captions. */
  protected async startTranslating(): Promise<void> {
    while (this.refining && !this.stopped) await sleep(20)
    this.asr?.dispose()
    this.refiner?.dispose()
    this.judge?.dispose()
    this.refiner = this.judge = null
    this.cfg.translateLater = false
    // Reports the loading state, which also extends the watchdog timeout of the main process.
    this.emit({ type: 'state', state: 'loading' })
    await this.mt?.start().catch((e: Error) => {
      this.emit({ type: 'state', state: 'error', code: 'translator-start', detail: e.message })
      throw e
    })
    void this.translateLoop()
  }

  /** Speaker tracking processes audio that recognition has already read. */
  protected async followSpeakers(modelPath: string, gpu: BackendInfo | null, threads: number): Promise<void> {
    const startMs = Math.max(0, Math.min(this.cfg.startOffsetMs, ...this.unlabelled.map((s) => s.t0)))
    this.tracking = true
    try {
      const d = await Diarizer.load({
        modelPath,
        voicePath: this.cfg.models.voice,
        gpu,
        threads,
        file: this.cfg.batch,
        startMs,
        voices: this.cfg.voices.map((v) => ({ id: v.id, pcm: toFloat(v.pcm), score: v.pcm.length / 16, enrolled: v.enrolled })),
        slice: (a, b) => this.reader.slice(a, b),
        onMerge: (from, into) => this.emit({ type: 'same-voice', from, into }),
        onSample: (s) => this.emit({ type: 'voice', id: s.id, pcm: Int16Array.from(s.pcm, (v) => Math.max(-32768, Math.min(32767, v * 32768))) })
      })
      this.diarizer = d
      let heard = startMs
      while (!this.stopped) {
        const room = Math.min(1000, this.reader.posMs - heard)
        // Files use whole seconds: block boundaries must not depend on the speed of the computer, otherwise every run
        // would detect different speakers.
        if (room < (this.cfg.batch && !this.speakersFlushed ? 1000 : 160)) {
          if (this.speakersFlushed) {
            await d.flush()
            this.label(d.throughMs + 1000)
            // Also runs after a pause within a session, when more audio may follow.
            if (this.finishing) await this.recheck(d)
            this.speakersFlushed()
            this.speakersFlushed = null
          } else await sleep(60)
          continue
        }
        const from = heard
        heard += room
        const speech = this.cfg.batch || from < this.cfg.startOffsetMs || this.speechAt.some((t) => t >= from && t <= heard + 100)
        if (await d.advance(room, speech)) this.label(d.throughMs)
        this.speechAt = this.speechAt.filter((t) => t > from - 1000)
      }
    } catch (e) {
      if (!this.stopped) this.emit({ type: 'notice', code: 'speakers-failed', detail: (e as Error).message })
    } finally {
      this.tracking = false
      this.diarizer?.dispose()
      this.diarizer = null
      this.speakersFlushed?.()
      this.speakersFlushed = null
    }
  }

  /** Assigns speakers to all captions that speaker tracking has passed. */
  protected label(throughMs: number): void {
    if (!this.diarizer) return
    const ready = this.unlabelled.filter((s) => s.t1 <= throughMs)
    this.unlabelled = this.unlabelled.filter((s) => s.t1 > throughMs)
    this.labelled = [...this.labelled, ...ready].filter((s) => s.t1 > throughMs - RELABEL_MS || ready.includes(s))
    if (!this.labelled.length) return
    const turns = this.diarizer.turns
    for (const s of this.labelled) {
      const { spk, mixed } = speakerOf(turns, s.t0, s.t1)
      // A later pass may identify a speaker but never removes an existing attribution.
      if ((s.spk === spk && s.mixed === mixed) || (s.spk && !spk)) continue
      Object.assign(s, { spk, mixed })
      this.emit({ type: 'segment', segment: { ...s } })
    }
  }

  /** Compares every caption with all voices of the recording once more after all audio has been processed. */
  protected async recheck(d: Diarizer): Promise<void> {
    const { captions } = this
    for (const c of captions) if (c.spk) c.spk = d.current(c.spk)
    const moved = await recheckSpeakers(captions, async (t0, t1) => {
      // This step takes minutes for very long recordings. Progress must be reported, because the watchdog replaces a
      // silent engine.
      this.report()
      return this.stopped ? null : d.voiceprint(await this.reader.slice(t0, t1))
    })
    if (this.stopped) return
    for (const [i, spk] of moved) {
      captions[i].spk = spk
      this.emit({ type: 'segment', segment: { ...captions[i] } })
    }
  }

  protected checkIdle(): void {
    if (this.toRefine.length || this.refining || this.toTranslate.length || this.translating) return
    this.idle.splice(0).forEach((f) => f())
  }

  async dispose(): Promise<void> {
    this.stopped = true
    this.liveAbort?.abort()
    this.mt?.stop()
    await this.reader?.close().catch(() => {})
    this.asr?.dispose()
    this.judge?.dispose()
    this.refiner?.dispose()
    this.vad?.dispose()
  }

  protected get nowMs(): number {
    return this.history.endMs
  }

  // ---- audio -> tokens ----------------------------------------------------

  protected async process(f: Float32Array): Promise<void> {
    const joined = new Float32Array(this.vadRest.length + f.length)
    joined.set(this.vadRest)
    joined.set(f, this.vadRest.length)
    const whole = joined.length - (joined.length % VAD_BLOCK)
    if (whole) await this.vad.feed(joined.subarray(0, whole))
    this.vadRest = joined.slice(whole)
    // The speaker model is the only consumer of this queue and trims it.
    if (this.vad.near && this.cfg.models.diar) this.speechAt.push(this.reader.posMs)
    if (this.vad.speech !== this.speaking) {
      this.speaking = this.vad.speech
      this.emit({ type: 'speech', speech: this.speaking })
    }

    if (!this.asr.active) {
      if (!this.vad.near) return
      const base = Math.max(this.lastCutEnd, this.nowMs - PREROLL_MS - f.length / 16)
      await this.asr.begin(base)
      this.asrRest = [this.history.slice(base, this.nowMs)]
      this.asrRestMs = this.nowMs - base
    } else {
      this.asrRest.push(f)
      this.asrRestMs += f.length / 16
    }
    this.trackPause()
    if (this.vad.speech) {
      this.unheard ??= { from: this.nowMs - PREROLL_MS - f.length / 16, ms: 0 }
      this.unheard.ms += f.length / 16
    }
    await this.feedAsr(false)
    this.advance()
    await this.maintainStream()
  }

  /** Whether the speaker has continued since the end of the previous caption. */
  protected get resumed(): boolean {
    return this.resumedAt > this.lastCutEnd
  }

  protected trackPause(): void {
    if (this.vad.near || this.vad.silenceMs < PAUSE_FROM_MS) {
      // Later pauses belong to the open caption, whose first word may be short and followed by a pause itself.
      if (this.pauseAt !== null && !this.resumed) this.resumedAt = this.nowMs
      this.pauseAt = null
    } else this.pauseAt ??= this.nowMs - this.vadRest.length / 16 - this.vad.silenceMs
  }

  /** Second pass that covers everything spoken before the present pause. */
  protected get assessed(): Early | null {
    return this.early && this.early.id === this.nextId && this.early.pause === this.pauseAt ? this.early : null
  }

  /** Silence required to end the open caption, or null while the second pass has not assessed it. */
  protected get pauseMs(): number | null {
    const complete = this.assessed?.complete ?? null
    return complete === null ? null : interpolate(PAUSE[this.cfg.srcLang] ?? PAUSE.en, complete)
  }

  /** Position in the recording from which the caption that begins with this token has to be heard. */
  protected heardFrom(first: { t0: number }): number {
    const start = first.t0 - TOKEN_DELAY_MAX_MS
    // The first word may have been removed as a late word of the previous caption.
    return Math.max(this.lastCutEnd, Math.min(start, this.unheardFrom ?? start, this.resumed ? this.resumedAt - PREROLL_MS : start))
  }

  protected async feedAsr(force: boolean): Promise<void> {
    // Decode larger blocks while behind: fewer calls catch up faster.
    const block = this.lagMs > 1000 ? 640 : 80
    if (!this.asrRest.length || !this.asr.active || (!force && this.asrRestMs < block)) return
    const n = this.asrRest.reduce((a, b) => a + b.length, 0)
    const all = new Float32Array(n)
    let at = 0
    for (const r of this.asrRest) {
      all.set(r, at)
      at += r.length
    }
    this.asrRest = []
    this.asrRestMs = 0
    this.accept(await this.asr.feed(all))
  }

  protected accept(tokens: Tok[]): void {
    const own = this.withoutLate(tokens)
    if (!own.length) return
    const { unheard } = this
    if (unheard && own.some((t) => units(t.text).length)) {
      // The caption begins with speech that the stream has not recognized.
      if (!this.segmenter.pending.length && own[0].t0 - TOKEN_DELAY_MAX_MS - unheard.from >= UNHEARD_MS) this.unheardFrom = unheard.from
      this.unheard = null
    }
    this.segmenter.push(own)
    this.showLive()
  }

  /** Removes the words that belong to a caption already completed by the second pass. */
  protected withoutLate(tokens: Tok[]): Tok[] {
    if (!this.late) return tokens
    let i = 0
    for (let inside = false; i < tokens.length; i++) {
      const { text, t0 } = tokens[i]
      const words = units(text)
      // The remaining tokens of a word that has been removed. Chinese has no spaces, but every character is a word.
      if (inside && words.length && !/^[\s\p{Script=Han}]/u.test(text)) continue
      if (words.length) {
        const silent = !this.resumed || t0 < this.resumedAt - ONSET_MS
        if (!silent && !this.late[0]?.startsWith(words[0])) {
          this.late = null
          break
        }
        this.late.splice(0, words.length)
      }
      inside = words.length > 0
    }
    return tokens.slice(i)
  }

  protected advance(): void {
    this.cutKnown()
    for (;;) {
      const { assessed, pauseMs } = this
      const known = assessed?.text && pauseMs !== null && this.vad.silenceMs >= pauseMs ? assessed.text : null
      // The constant pause only applies if the second pass has not assessed the text.
      const cut = known !== null ? this.endAtPause(known) : this.segmenter.next(pauseMs === null && !this.awaited ? this.quietMs : 0, this.heard?.id === this.nextId ? LONG_MAX_MS : undefined)
      if (!cut) break
      this.finishSentence(cut, known, known !== null)
      this.showLive()
    }
    if (this.probeDue || this.earlyDue || this.unheardDue) void this.refineLoop()
    if (this.paused && this.live.src !== this.live.translated) void this.translateLoop()
  }

  /** Ends the caption although the recognizer has not emitted its last words yet. */
  protected endAtPause(text: string): Cut | null {
    const missing = missingTail(this.segmenter.text, text)
    const cut = this.segmenter.end()
    if (cut) this.late = missing
    return cut
  }

  /** Known duration of silence after the last word received. */
  protected get quietMs(): number {
    return this.segmenter.quietMs(this.asr.decodedMs, this.vad.silenceMs)
  }

  /** A full stop or a short silence indicates that the open text may be a complete sentence. */
  protected get paused(): boolean {
    const { pauseMs } = this
    if (pauseMs !== null) return pauseMs <= PROMISING_MS || this.vad.silenceMs >= PROMISING_MS
    return SENTENCE_END.test(this.segmenter.text) || this.quietMs >= SPECULATE_MS
  }

  /** Whether the second pass can hear the open caption during the present pause. */
  protected get assessable(): boolean {
    if (!this.refiner || this.finishing || this.pauseAt === null || !this.segmenter.pending.length) return false
    if (this.refineOnGpu) return this.lagMs < SHED_MS
    return !this.cfg.eco && this.lagMs < CPU_LIVE_LAG_MS && this.refineLoad <= REFINE_LOAD_MAX
  }

  /** The assessment of the present pause is not available yet, but will be soon. */
  protected get awaited(): boolean {
    return this.vad.silenceMs < AWAIT_MS && this.assessable && (this.heardPause !== this.pauseAt || this.early?.text === null)
  }

  /**
   * The second pass starts at the beginning of a pause. It decides whether the sentence is complete and provides its
   * final text; the result is discarded if the speaker continues.
   */
  protected get earlyDue(): boolean {
    if (!this.assessable || this.heardPause === this.pauseAt) return false
    const { pending } = this.segmenter
    const fresh = this.heard?.id === this.nextId ? this.pauseAt! - this.heard.to : Infinity
    if (fresh > -ASSESS_MS && fresh < REHEAR_MS && this.vad.silenceMs < PROMISING_MS) return false
    return this.refineOnGpu || this.refineLoad * (this.pauseAt! - pending[0].t0) <= EARLY_MAX_MS || this.vad.silenceMs >= EARLY_LATE_MS
  }

  /**
   * Whether the processor is fast enough to probe for sentence ends. This also applies on battery power: probes are a
   * small part of the workload, and without them sentences become long and their translations take twice as long to
   * arrive.
   */
  protected get canProbe(): boolean {
    return this.lagMs < CPU_LIVE_LAG_MS && this.refineLoad > 0 && this.refineLoad < PROBE_LOAD_MAX
  }

  protected doubtful(stream: string, second: string, confidence: number | null): boolean {
    return (
      this.judge !== null && !this.cfg.eco && !this.finishing && this.lagMs < CPU_LIVE_LAG_MS && this.judgeLoad < DOUBT_LOAD_MAX &&
      units(second).length > 0 && (confidence ?? 0) < CERTAIN && distance(stream, second) >= DOUBT
    )
  }

  /** Text of the third model, unless it is rejected as implausible. */
  protected async ask(audio: Float32Array, second: string): Promise<string> {
    const began = performance.now()
    const third = await this.judge!.run(audio)
    const load = (performance.now() - began) / (audio.length / 16)
    this.judgeLoad = this.judgeLoad ? this.judgeLoad + (load - this.judgeLoad) * 0.3 : load
    return chooseTranscript(second, third)
  }

  /** Runs the second pass and measures its computing time per second of audio. */
  protected async secondPass(audio: Float32Array): Promise<Hearing & Evidence> {
    const began = performance.now()
    const heard = await this.refiner!.hear(audio)
    const load = (performance.now() - began) / (audio.length / 16)
    this.refineLoad = this.refineLoad ? this.refineLoad + (load - this.refineLoad) * 0.3 : load
    return { ...heard, ms: audio.length / 16 }
  }

  protected async hearEarly(): Promise<void> {
    const pause = (this.heardPause = this.pauseAt!)
    const early: Early = (this.early = { id: this.nextId, pause, text: null, complete: null })
    const { heard: known } = this
    if (known?.id === this.nextId && known.to >= pause + ASSESS_MS) {
      Object.assign(early, { text: known.text, complete: known.complete })
      this.effort.reused++
      void this.translateLoop()
      return
    }
    const stream = this.segmenter.text
    const from = this.heardFrom(this.segmenter.pending[0])
    // Includes a search for sentence ends.
    this.lastProbe = this.nowMs
    this.effort.early++
    this.earlyMs = 0
    try {
      const to = Math.min(this.nowMs, pause + CLOSING_MS)
      const audio = this.history.slice(from, to)
      this.effort.wastedMs += this.earlyMs = audio.length / 16
      const result = await this.secondPass(audio)
      const { text: second, complete } = result
      const missing = missingTail(stream, second).length
      const heard = units(second)
      // Only the current wording is worth further computing time; if the speaker continued, the result is discarded.
      const third = this.assessed === early && this.doubtful(stream, heard.slice(0, heard.length - missing).join(' '), result.confidence) ? await this.ask(audio, second) : second
      early.text = this.repaired(stream, chooseTranscript(stream, third, third === second ? result : undefined))
      // The streaming text is not known to be complete.
      if (early.text === stream && missing) this.early = null
      else {
        early.complete = complete
        this.keep({ id: early.id, to, text: early.text, complete, compared: 0, audioMs: audio.length / 16 })
      }
    } catch {
      this.early = null
    }
    void this.translateLoop()
  }

  /**
   * The streaming model is set to one language and usually emits nothing for a sentence in another one, such as an English
   * quotation in a Chinese lecture. The second pass recognizes both.
   */
  protected get unheardDue(): boolean {
    const { unheard } = this
    if (!unheard || !this.refiner || this.segmenter.pending.length || unheard.ms < UNHEARD_MS) return false
    if (this.lagMs >= (this.refineOnGpu ? SHED_MS : CPU_LIVE_LAG_MS)) return false
    return this.finishing || unheard.ms >= UNHEARD_MAX_MS || (this.pauseAt !== null && this.asr.decodedMs >= this.pauseAt)
  }

  protected async hearUnheard(): Promise<void> {
    const { nextId: id, pauseAt: pause } = this
    const { from, ms } = this.unheard!
    this.unheard = null
    const start = Math.max(this.lastCutEnd, from)
    const to = Math.min(this.nowMs, (pause ?? this.nowMs) + CLOSING_MS)
    const audio = this.history.slice(start, to)
    const result = await this.secondPass(audio)
    const { text, complete, confidence } = result
    if (id !== this.nextId || !credible(text, { confidence, ms })) return
    this.unheardFrom = start
    // The stream has continued in the meantime, and its caption is heard from the same position.
    if (this.segmenter.pending.length) return
    this.effort.unheard++
    const words = text.match(/[\u3400-\u9fff]|\s*[^\s\u3400-\u9fff]+/gu) ?? []
    const step = (to - start) / words.length
    this.segmenter.push(words.map((w, i) => ({ text: w, t0: start + i * step, t1: start + (i + 1) * step, p: confidence ?? 0 })))
    if (pause !== null) {
      this.early = { id, pause, text, complete }
      this.heardPause = pause
    }
    this.keep({ id, to, text, complete, compared: 0, audioMs: result.ms })
  }

  /** Beginning of the open caption, if it was heard before the caption was divided from the previous one. */
  protected get beginning(): string | undefined {
    return this.heard?.id === this.nextId ? this.heard.beginning : undefined
  }

  /** Corrects errors that a border within connected speech causes at the first words. */
  protected repaired(stream: string, text: string, before = this.before, beginning = this.beginning): string {
    const own = withoutRepeated(before, stream, text)
    return beginning ? withBeginning(beginning, stream, own) : own
  }

  protected keep(heard: Heard): void {
    // The caption may have ended in the meantime.
    if (heard.id !== this.nextId) return
    heard.beginning ??= this.beginning
    this.heard = heard
    this.showLive()
  }

  /**
   * Ends captions at the boundaries that the second pass has found within the open text. The stream emits words later than
   * they are spoken and usually has not reached such a boundary when the second pass reports it, so the comparison is
   * repeated for new words. Sentence ends are used at any time, commas only in long captions.
   */
  protected cutKnown(): boolean {
    const { heard, segmenter: { pending } } = this
    if (heard?.id !== this.nextId || !pending.length || heard.compared === pending.length) return false
    heard.compared = pending.length
    const { text } = heard
    const start = pending[0].t0
    const sentence = lastInnerSentenceEnd(text)
    const long = spokenMs(pending) >= LONG_MS
    for (const end of [...(sentence < 0 ? [] : [sentence]), ...(long ? innerClauseEnds(text) : [])]) {
      const head = text.slice(0, end).trim()
      const at = locateBoundary(pending, head, text.slice(end))
      if (end !== sentence && (at < 0 || pending[at].t1 - start < CLAUSE_MS)) continue
      const cut = this.segmenter.cutAfter(at)
      if (!cut) continue
      const { early } = this
      this.finishSentence(cut, head, false, missedWords(this.segmenter.pending, text.slice(end)) >= MISSED_WORDS)
      const rest = { id: this.nextId, text: text.slice(end).trim() }
      this.heard = { ...heard, ...rest, compared: 0, beginning: rest.text }
      if (early?.id === heard.id && early.text === text) this.early = { ...early, ...rest }
      this.showLive()
      return true
    }
    return false
  }

  protected get probeDue(): boolean {
    const p = this.segmenter.pending
    if (this.refiner === null || !p.length || !(this.refineOnGpu ? this.finishing || this.lagMs < SHED_MS : this.canProbe)) return false
    if (this.promising) return true
    return (
      p[p.length - 1].t1 - p[0].t0 >= PROBE_FROM_MS &&
      this.nowMs - this.lastProbe >= (this.cfg.eco && this.refineOnGpu ? PROBE_EVERY_ECO_MS : PROBE_EVERY_MS)
    )
  }

  /**
   * The sentence was probably complete at the last pause, but the speaker continued before the pause was long enough.
   * A few further words are sufficient to confirm it.
   */
  protected get promising(): boolean {
    const { early } = this
    const { text } = this.segmenter
    return (
      early !== null && early.id === this.nextId && early.complete !== null && early.complete >= (PROMISING[this.cfg.srcLang] ?? PROMISING.en) &&
      this.pauseAt === null && units(text).length >= units(early.text ?? '').length + FOLLOWING_WORDS
    )
  }

  /**
   * The streaming model rarely emits full stops when a speaker does not pause, whereas the refiner does. The refiner
   * therefore reads the unfinished text, the stream is cut where it detects a sentence end, and its text for that
   * sentence is reused as the final text.
   */
  protected async probe(): Promise<void> {
    this.lastProbe = this.nowMs
    const { promising } = this
    if (promising) this.early = null // confirmed once only
    if (!promising && this.probeYield < PROBE_WORTH && !this.finishing && this.probesSkipped < PROBE_SKIP) {
      this.probesSkipped++
      return
    }
    this.probesSkipped = 0
    const first = this.segmenter.pending[0]
    const from = this.heardFrom(first)
    const audio = this.history.slice(from, this.nowMs)
    this.effort.probes++
    this.effort.wastedMs += audio.length / 16
    const to = this.nowMs
    const result = await this.secondPass(audio)
    const { text, complete } = result
    if (this.segmenter.pending[0] !== first) return
    const useful = lastInnerSentenceEnd(text) >= 0
    if (!promising) this.probeYield += ((useful ? 1 : 0) - this.probeYield) * 0.1
    if (useful) this.effort.probeHits++
    this.keep({ id: this.nextId, to, text: this.repaired(this.segmenter.text, chooseTranscript(this.segmenter.text, text, result)), complete, compared: 0, audioMs: audio.length / 16 })
    if (this.cutKnown()) this.effort.wastedMs -= this.lastCutEnd - from
  }

  /** The second pass has already heard exactly the words of this caption. */
  protected knows(text: string): Heard | null {
    const { heard } = this
    if (heard?.id !== this.nextId) return null
    const [a, b] = [units(text), units(heard.text)]
    return a.length && a[a.length - 1] === b[b.length - 1] && Math.abs(a.length - b.length) <= 1 + a.length * 0.1 && lastInnerSentenceEnd(heard.text) < 0 ? heard : null
  }

  /** Suspends the recognizer in silence and renews long streams, which keeps memory usage and latency constant. */
  protected async maintainStream(): Promise<void> {
    if (!this.asr.active) return
    const empty = this.segmenter.pending.length === 0
    const asleep = empty && !this.vad.near && this.vad.silenceMs > SLEEP_AFTER_MS
    if (asleep && !this.refining) this.unheard = null
    const pauseRenew = empty && !(this.unheard && this.unheard.ms >= UNHEARD_MS) && this.asr.ageMs > RENEW_SOFT_MS && this.vad.silenceMs > 256
    const forced = this.asr.ageMs > RENEW_HARD_MS
    if (!asleep && !pauseRenew && !forced) return
    await this.feedAsr(true)
    this.accept(await this.asr.end())
    for (let c = this.segmenter.flush(); c; c = this.segmenter.flush()) this.finishSentence(c)
    this.lastCutEnd = Math.max(this.lastCutEnd, asleep ? 0 : this.nowMs)
    if (!asleep) await this.asr.begin(this.nowMs)
  }

  // ---- sentence -> refined text -> translation ----------------------------

  /**
   * @param settled the refined text needs no further examination
   * @param missed the stream has missed words directly behind the cut, which belong to the next caption
   */
  protected finishSentence(cut: Cut, refined: string | null = null, settled = false, missed = false): void {
    if (!units(cut.text).length) return
    const { beginning } = this
    const known = refined === null ? this.knows(cut.text) : null
    if (known) {
      refined = known.text
      this.effort.reused++
      this.effort.wastedMs -= known.audioMs
    }
    const from = this.heardFrom(cut)
    let to: number
    if (cut.nextT0 !== null) {
      // The gap between both words lies before the (delayed) start of the next token.
      const hi = cut.nextT0 - 80
      const late = missed ? Math.min(hi, cut.lastT0 + BORDER_MS) : hi
      to = this.history.quietest(Math.max(from, Math.min(cut.lastT0 - 100, late - 450)), late, missed ? cut.lastT0 : cut.nextT0 - BORDER_MS)
    } else to = Math.min(this.nowMs, (this.pauseAt ?? cut.t1) + CLOSING_MS)
    this.lastCutEnd = to
    // Keep displaying the live translation until the final one is ready.
    const open = this.heard?.id === this.nextId ? continueText(this.heard.text, cut.text) : cut.text
    // The corrected text can only be used if it does not contain words behind the cut.
    const src = refined ?? (units(open).length <= units(cut.text).length + (this.segmenter.pending.length ? 1 : Infinity) ? open : cut.text)
    let { hypothesis: draft, shown: tgt } = this.live.id === this.nextId ? this.live : newLive(this.nextId)
    // If the caption is divided, the translation of the second part moves to the next caption instead of disappearing.
    const rest = units(this.segmenter.text).length
    const border = rest ? sentenceBorder(draft, units(src).length / (units(src).length + rest)) : null
    const live = newLive(this.nextId + 1)
    if (border !== null) {
      Object.assign(live, { hypothesis: draft.slice(border), stable: tgt.slice(border).trimEnd() })
      draft = draft.slice(0, border).trimEnd()
      tgt = tgt.slice(0, border).trimEnd()
    }
    const segment: Segment = {
      id: this.nextId++,
      t0: Math.round(this.cfg.startOffsetMs + Math.max(from, cut.t0 - TOKEN_DELAY_MS)),
      t1: Math.round(this.cfg.startOffsetMs + to),
      src,
      tgt,
      done: false
    }
    this.live = live
    this.emit({ type: 'segment', segment: { ...segment } })
    this.effort.cuts[cut.reason]++
    if (settled) this.countEarly()
    this.courses.push({ id: segment.id, reason: cut.reason, endMs: to, silenceMs: this.vad.silenceMs, cutMs: this.nowMs, ...(settled && { early: true }) })
    if (this.courses.length > COURSES) this.courses.shift()
    const job: Pending = {
      stream: cut.text,
      segment,
      before: this.before,
      beginning,
      draft,
      refineFrom: refined === null ? this.cfg.startOffsetMs + from : null,
      from: this.cfg.startOffsetMs + from,
      pause: this.pauseAt ?? undefined,
      settled,
      refined,
      // A letter of another language is an error of the stream.
      sure: foreignLetters(cut.text).length ? 0 : cut.sure,
      endedAt: performance.now()
    }
    this.before = src
    if (this.cfg.models.diar) {
      this.unlabelled.push(segment)
      this.captions.push(segment)
    }
    this.toRefine.push(job)
    void this.refineLoop()
  }

  /**
   * Refining a sentence always improves accuracy. If computing time or power is limited, sentences with high
   * streaming confidence are skipped: omitting 28 % of the audio this way costs 0.5 percentage points of word error
   * rate, compared to 1.4 for random omission.
   */
  protected worthRefining(job: Pending): boolean {
    if (this.finishing) return true
    const patience = this.onGpu ? SHED_MS : CPU_LIVE_LAG_MS
    if (this.toRefine.length > 3 || this.lagMs > patience) return false
    const scarce = !this.refineOnGpu && (this.cfg.eco || this.refineLoad > REFINE_LOAD_MAX || this.toRefine.length > 0)
    return !scarce || job.sure < (this.refineLoad > REFINE_LOAD_MAX ? SURE_SLOW : SURE)
  }

  protected async refineLoop(): Promise<void> {
    if (this.refining) return
    this.refining = true
    for (;;) {
      const job = this.toRefine.shift()
      // Invariant: the sentence always proceeds with the streaming text if refinement fails, and `refining` is always
      // reset.
      if (job) await this.refine(job).catch((e: Error) => this.emit({ type: 'notice', code: 'refine-failed', detail: e.message }))
      if (!job) {
        if (this.probeDue) await this.probe().catch(() => {})
        else if (this.earlyDue) await this.hearEarly()
        else if (this.unheardDue) await this.hearUnheard().catch(() => {})
        else break
        continue
      }
      this.toTranslate.push(job)
      this.mark(job.segment.id, { refinedMs: this.nowMs })
      if (!this.guessed(job.segment)) this.liveAbort?.abort()
      void this.translateLoop()
    }
    this.refining = false
    this.checkIdle()
  }

  protected mark(id: number, c: Partial<Course>): void {
    const course = this.courses.findLast((x) => x.id === id)
    if (course) Object.assign(course, c)
  }

  protected countEarly(): void {
    this.effort.earlyUsed++
    this.effort.wastedMs -= this.earlyMs
  }

  /** Refines one sentence unless the available time is insufficient. */
  protected async refine(job: Pending): Promise<void> {
    // Skip refinement when the computer cannot keep up; the streaming text remains usable.
    const { early } = this
    let evidence: (Hearing & Evidence) | null = null
    if (job.refined === null && early?.text && early.id === job.segment.id && early.pause === job.pause) {
      job.refined = early.text
      job.settled = true
      this.countEarly()
      this.mark(job.segment.id, { early: true })
    }
    else if (this.refiner && job.refineFrom !== null && this.worthRefining(job)) {
      const audio = await this.reader.slice(job.refineFrom, job.segment.t1)
      if (audio.length > 4000) evidence = await this.secondPass(audio).catch(() => null)
      job.refined = evidence?.text ?? null
    }
    if (job.refined !== null) {
      const { stream } = job
      const chosen = job.settled ? job.refined : this.repaired(stream, chooseTranscript(stream, job.refined, evidence ?? undefined), job.before, job.beginning)
      const terms = this.refiner?.takesTerms ? [] : this.vocabulary
      const put = (text: string): void => {
        job.segment.src = terms.length ? restoreTerms(stream, text, terms) : text
        this.emit({ type: 'segment', segment: { ...job.segment } })
      }
      // The displayed text may already contain an accepted result of an earlier second pass.
      put(chosen === stream ? job.segment.src : chosen)
      if (!job.settled && !this.toRefine.length && this.doubtful(stream, job.refined, evidence?.confidence ?? null)) {
        const audio = await this.reader.slice(job.from, job.segment.t1)
        const third = audio.length > 4000 ? await this.ask(audio, job.refined).catch(() => null) : null
        if (third !== null) put(chooseTranscript(stream, third))
      }
    }
  }

  protected async translateLoop(): Promise<void> {
    if (this.translating || this.cfg.translateLater) return
    this.translating = true
    for (;;) {
      const newest = !this.finishing && this.toTranslate.length > TRANSLATE_NEWEST_FROM
      const job = newest ? this.toTranslate.pop() : this.toTranslate.shift()
      if (job) await this.translateFinal(job)
      // A sentence may have been queued during the await, while this loop still counted as running.
      else if (!(await this.translateLive()) && !this.toTranslate.length) break
    }
    this.translating = false
    this.checkIdle()
  }

  /**
   * Preceding sentences used as translation context. The list grows at its end and is trimmed only occasionally: as
   * long as its beginning is unchanged, the translator can reuse its KV cache.
   */
  protected context(id: number, c = this.conversation): Turn[] {
    const last = c[c.length - 1]
    // A deferred caption is inserted at its original position.
    if (last && last.id >= id) return c.filter((t) => t.id < id).slice(-CONTEXT_KEEP)
    return c
  }

  /** Prescribed translations for this sentence: glossary entries and converted large numbers. */
  protected references(text: string): GlossaryTerm[] {
    return [...numberTerms(text, this.cfg.tgtLang), ...matchTerms(text, this.cfg.terms)]
  }

  protected remember(id: number, src: string, tgt: string, c = this.conversation): void {
    if (!tgt || (c.length && c[c.length - 1].id >= id)) return
    c.push({ id, src, tgt })
    const size = c.reduce((n, t) => n + t.src.length + t.tgt.length, 0)
    if (c.length > CONTEXT_MAX || size > CONTEXT_MAX_CHARS) c.splice(0, c.length - CONTEXT_KEEP)
  }

  /** Everything that the translation of a sentence depends on, apart from the text displayed before. */
  protected material(id: number, text: string, conversation = this.conversation): Material {
    return { text, background: '', history: this.context(id, conversation), terms: this.references(text) }
  }

  /** Whether this caption was already translated in full from the same text, context and terms while it was still open. */
  protected guessed(s: Segment): boolean {
    return this.guess?.id === s.id && this.guess.key === JSON.stringify(this.material(s.id, stripFillers(s.src)))
  }

  /**
   * Translates a complete sentence. `draft` only saves computing time: the model verifies every part of it against the present
   * text. If the result contradicts its source, the sentence is translated once more without the context, whose earlier
   * translations are the most frequent cause, and the version with fewer contradictions is used.
   */
  protected async complete(m: Material, options: Pick<TranslateRequest, 'draft' | 'firm' | 'lane' | 'signal'> = {}): Promise<Translation> {
    const { tgtLang } = this.cfg
    const before = m.history[m.history.length - 1]
    const weigh = (tgt: string): number => risksOf(m.text, tgt, tgtLang, { terms: m.terms, before }).length
    const tgt = await this.mt!.translate({ ...m, slack: SLACK, ...options })
    const risks = weigh(tgt)
    if (!risks || options.signal?.aborted) return { tgt, sound: !risks }
    this.effort.doubts++
    if (!m.history.length) return { tgt, sound: false }
    const other = await this.mt!.translate({ ...m, history: [], lane: options.lane, signal: options.signal })
    const left = weigh(other)
    if (left >= risks) return { tgt, sound: false }
    this.effort.corrected++
    return { tgt: other, sound: !left }
  }

  protected async translateFinal(job: Pending, lane = 0, conversation = this.conversation): Promise<void> {
    const { segment, draft = segment.tgt } = job
    const text = stripFillers(segment.src)
    if (!this.mt) segment.tgt = ''
    else if (!units(text).length) segment.tgt = ''
    else {
      try {
        const guess = this.guessed(segment) ? await this.guess!.result : null
        if (guess?.tgt) {
          this.effort.guessesUsed++
          this.mark(segment.id, { guess: true })
        }
        // Most of the text displayed so far is usually correct and only needs to be verified.
        const { tgt, sound } = guess?.tgt ? guess : await this.complete(this.material(segment.id, text, conversation), { draft, firm: segment.tgt.length, lane })
        segment.tgt = tgt
        if (text.length >= 20 && segment.tgt) this.growth += (segment.tgt.length / text.length - this.growth) * 0.15
        // An error in the context would be repeated in the following sentences.
        if (sound) this.remember(segment.id, text, tgt, conversation)
      } catch (e) {
        // Reported once when the translator has stopped permanently.
        if (!this.mt.failed) this.emit({ type: 'notice', code: 'translator-restart', detail: (e as Error).message })
      }
    }
    segment.done = true
    this.emit({ type: 'segment', segment: { ...segment } })
    this.mark(segment.id, { doneMs: this.nowMs })
    this.latencies = [...this.latencies.slice(-20), performance.now() - job.endedAt]
  }

  // ---- live caption -------------------------------------------------------

  /** Best known text of the open caption: the second pass corrects words of the stream as soon as it has heard them. */
  protected get openText(): string {
    const { heard, segmenter: { text } } = this
    if (heard?.id !== this.nextId || !text) return text
    const open = continueText(heard.text, text)
    // The second pass ends almost any text with a full stop.
    return this.pauseAt === null ? open.replace(/[.。]$/, '') : open
  }

  protected showLive(): void {
    const src = this.openText
    if (this.live.id !== this.nextId) {
      this.live = newLive(this.nextId)
    }
    if (src === this.live.src) return
    this.live.src = src
    this.emitLive()
    if (src) void this.translateLoop()
  }

  protected emitLive(): void {
    const { id, src, stable, hypothesis, cut, whole } = this.live
    if (!src) return this.clearLive()
    const tail = hypothesis.slice(stable.length)
    const tgtTentative = whole ? tail : cut !== null ? wholeWords(hypothesis, Math.max(stable.length, cut)).slice(stable.length) : maskTail(tail)
    this.live.shown = stable + tgtTentative
    this.emit({
      type: 'live',
      caption: {
        id,
        t0: this.cfg.startOffsetMs + Math.max(0, (this.segmenter.pending[0]?.t0 ?? this.nowMs) - TOKEN_DELAY_MS),
        src,
        tgtStable: stable,
        tgtTentative
      }
    })
  }

  protected clearLive(): void {
    this.emit({ type: 'live', caption: null })
  }

  /**
   * Translates the unfinished sentence. While the text only grows, the part that two consecutive attempts agree on is the
   * forced beginning of the next one, so that the display grows instead of being rewritten. It is based on an earlier text,
   * therefore it is not forced after a correction of the text, and never on a translation that may become final. The previous
   * attempt is then only a draft, of which the model keeps what is still correct.
   */
  protected async translateLive(): Promise<boolean> {
    const live = this.live
    if (!this.mt || !this.cfg.liveTranslation || this.finishing) return false
    if (this.lagMs > (this.onGpu ? SHED_MS : CPU_LIVE_LAG_MS)) return false
    const { paused } = this
    if (!paused && performance.now() < this.liveAgain) return false
    const early = this.assessed
    // Refined text is about to arrive; translating the streaming text now would only delay it.
    if (paused && (this.earlyDue || (early && !early.text))) return false
    const text = stripFillers(paused ? (early?.text ?? live.src) : dropOpenWord(live.src))
    const grown = units(text).length - units(live.translated).length
    if (units(text).length < 3 || text === live.translated) return false
    if (!paused && grown < (CLAUSE_END.test(text) ? 2 : this.onGpu ? LIVE_WORDS_GPU : this.cfg.eco ? LIVE_WORDS_CPU_ECO : LIVE_WORDS_CPU)) return false
    // Half of the unstable part would be hidden (maskTail), so a draft ends there, but never before the end of the displayed text,
    // which would disappear otherwise. During a pause the sentence is probably complete and is translated in full.
    const prefix = !paused && live.translated !== '' && extendsText(live.translated, text) ? live.stable : ''
    const from = live.stable.length
    const chars = paused ? 0 : Math.max(live.shown.length, from + Math.max(LIVE_CHARS_MIN, Math.floor((this.growth * text.length - from) / 2)))
    const ac = (this.liveAbort = new AbortController())
    const { signal } = ac
    const began = performance.now()
    try {
      const m = this.material(live.id, text)
      const draft = live.hypothesis
      // After a pause this may become the final text, so it is produced in the same way.
      const full = paused ? this.complete(m, { draft, firm: live.shown.length, signal }) : null
      const request = full ? full.then((r) => r.tgt) : this.mt.translate({ ...m, prefix, draft: draft.slice(prefix.length), firm: Math.max(0, live.shown.length - prefix.length), chars: chars - prefix.length, slack: SLACK, signal })
      this.effort.drafts++
      if (full) {
        this.effort.guesses++
        this.guess = { id: live.id, key: JSON.stringify(m), result: full.catch(() => null) }
      }
      const out = await request
      if (this.live !== live) return true
      live.translated = text
      const body = out.replace(/[。.!！?？…，,、\s]+$/u, '')
      live.cut = chars > 0 && out.length >= chars ? chars : null
      live.stable = agreedWords(live.hypothesis, body, live.cut !== null)
      live.hypothesis = body
      live.whole = !!full && !!early?.text
      this.emitLive()
      return true
    } catch {
      this.effort.draftsCancelled++
      this.effort.cancelledMs += performance.now() - began
      // Cancelled by a finished sentence, or the translator is restarting.
      return this.toTranslate.length > 0
    } finally {
      const rest = Math.max(this.onGpu ? REST_GPU : REST_CPU, this.cfg.eco ? REST_ECO : 0)
      this.liveAgain = performance.now() + (performance.now() - began) * rest
      this.liveAbort = null
    }
  }

  // ---- reporting ----------------------------------------------------------

  protected report(): void {
    const now = performance.now()
    if (now - this.lastStats < 1000) return
    this.lastStats = now
    const lag = this.lagMs
    const waiting = [...this.toRefine, ...this.toTranslate].reduce((a, j) => Math.min(a, j.segment.t0), Infinity)
    const posMs = Math.round(this.safeMs)
    this.emit({ type: 'progress', posMs, endMs: Math.round(this.reader.posMs + lag), doneMs: Math.min(posMs, waiting) })
    const sorted = [...this.latencies].sort((a, b) => a - b)
    const queue = this.toRefine.length + this.toTranslate.length
    this.emit({
      type: 'stats',
      stats: {
        asrLagMs: Math.round(lag),
        finalLatencyMs: Math.round(sorted[sorted.length >> 1] ?? 0),
        queue
      }
    })
    // A temporary backlog is normal after loading or a restart; only a persistent one is reported.
    if (lag < 3000 && queue < 4) this.keptUpAt = now
    if (!this.warnedSlow && !this.finishing && now - this.keptUpAt > SLOW_AFTER_MS) {
      this.warnedSlow = true
      this.emit({ type: 'notice', code: 'slow-hardware' })
    }
  }
}
