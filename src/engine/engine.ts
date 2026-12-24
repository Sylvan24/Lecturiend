import os from 'node:os'
import { initialize, type BackendInfo } from 'transcribe-cpp'
import type { EngineEvent, EngineStart, ErrorCode, GlossaryTerm, Segment } from '../shared/types'
import { AudioHistory } from './audio'
import { Diarizer, speakerOf } from './diarizer'
import { recheckSpeakers } from './recheck'
import { findGpu, Refiner, StreamRecognizer, Vad } from './recognizer'
import { RecordingReader, toFloat } from './recording'
import { lastInnerSentenceEnd, locateBoundary, Segmenter, type Cut } from './segmenter'
import { chooseTranscript, CLAUSE_END, commonPrefix, distance, dropOpenWord, maskTail, matchTerms, restoreTerms, SENTENCE_END, stripFillers, units } from './text'
import { Translator, type Turn } from './translator'

const VAD_BLOCK = 512
/** Silence after which the recogniser is put to sleep. */
const SLEEP_AFTER_MS = 1500
/** Audio replayed when speech resumes, so the first syllable is not lost. */
const PREROLL_MS = 480
/** A stream older than this is renewed at the next pause, and later at any cut. */
const RENEW_SOFT_MS = 120_000
const RENEW_HARD_MS = 300_000
/** Vocabulary beyond this size starts to hurt more than it helps. */
const MAX_VOCABULARY = 120
/**
 * Transducer tokens appear after the sound they stand for. Measured on 35
 * sentence starts: median 410 ms, 5th-95th percentile 119-814 ms.
 */
const TOKEN_DELAY_MS = 400
const TOKEN_DELAY_MAX_MS = 850
/** Look for a sentence end inside unfinished speech from this length on, and how often. */
const PROBE_FROM_MS = 4500
const PROBE_EVERY_MS = 4000
const PROBE_EVERY_ECO_MS = 8000
/**
 * In lectures every third such look finds a sentence end, in Chinese meetings hardly one in twenty. While fewer than
 * this share of the recent ones did, only one look in four is taken.
 */
const PROBE_WORTH = 0.1
const PROBE_SKIP = 3
/** Hearing a second of speech may cost a processor this much of a second for such a look. */
const PROBE_LOAD_MAX = 0.2
/** Further behind than this, optional work is dropped until recognition has caught up. */
const SHED_MS = 8000
/**
 * Live translation rests this many times as long as it worked. On a processor it
 * competes with recognition, so it gets at most half of the time.
 */
const REST_GPU = 0
const REST_CPU = 1
const REST_ECO = 2
/**
 * Live translation starts when this many new words have been said, or two at a
 * comma or a pause. Translating after every word costs a multiple of the energy
 * and mostly rewrites what is not certain yet.
 */
const LIVE_WORDS_GPU = 2
const LIVE_WORDS_CPU = 3
/** On battery a processor translates open sentences less often: drafts are the largest part of its work. */
const LIVE_WORDS_CPU_ECO = 7
/**
 * From this share of different words between the stream and the quick second pass on, a third model decides, where there
 * is one. In Chinese that is 40 % of the speech and brings most of what hearing everything with it would (RESEARCH.md, 30).
 */
const DOUBT = 0.2
/** Unless hearing one second takes longer than this on the computer at hand. */
const DOUBT_LOAD_MAX = 0.3
/** After this much silence the open sentence is translated as if it were finished. */
const SPECULATE_MS = 200
/** A draft writes at least this many new characters. */
const LIVE_CHARS_MIN = 6
/**
 * How much less likely (natural logarithm) the wording on screen may be than the best one and still stay: half as likely.
 * Without this, drafts waver between two equally good wordings. Final text never uses it.
 */
const LIVE_SLACK = 0.7
/** A sentence whose least certain word is this probable is usually right. */
const SURE = 0.91
/** On a processor that needs REFINE_LOAD_MAX or more, only the least certain 30 % are worth the wait: 6.7 % errors, 9.6 without. */
const SURE_SLOW = 0.86
/** Refinement on a processor may take this share of the speaking time before sentences are left out. */
const REFINE_LOAD_MAX = 0.4
/** On a processor, live translation waits while recognition is behind by more than this. */
const CPU_LIVE_LAG_MS = 1000
/** Context for translation grows to this many sentences, then only the last few are kept. */
const CONTEXT_MAX = 16
const CONTEXT_KEEP = 4
const CONTEXT_MAX_CHARS = 5000
/** With more finished sentences waiting than this, the newest is translated first. */
const TRANSLATE_NEWEST_FROM = 4
/** How often to look for new sound: while someone speaks, while nobody does, and while recording is paused. */
const POLL_MS = { speech: 40, quiet: 80, paused: 250 }
const PAUSED_AFTER_MS = 1000
/** Speakers of captions this recent are corrected when more is known. */
const RELABEL_MS = 60_000
/** Blocks of sound in a row that recognition may fail on. */
const FAILURES_MAX = 3
/** Behind for this long means the computer is too slow. */
const SLOW_AFTER_MS = 40_000

interface Live {
  id: number
  src: string
  /** Text of the last attempt. */
  translated: string
  hypothesis: string
  stable: string
  /** Of a draft that was not written to its end: how many characters behind the stable part may be shown. */
  cut: number | null
}
const newLive = (id: number): Live => ({ id, src: '', translated: '', hypothesis: '', stable: '', cut: null })

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface Pending {
  segment: Segment
  /** Where in the recording the second recognition pass starts, or null for none. */
  refineFrom: number | null
  /** Where in the recording the sentence starts. */
  from: number
  /** The third model has been asked, or need not be. */
  settled: boolean
  refined: string | null
  /** Probability of the least certain word in the streaming text. */
  sure: number
  endedAt: number
}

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
 * The live pipeline:
 *
 *   recording -> VAD -> streaming ASR -> segmenter -> refiner -> translator
 *       |                    |                                      ^
 *       |                    +--------- live translation -----------+
 *       +-> speakers
 *
 * The engine follows a recording that another process writes. Recognition,
 * refinement, translation and speaker tracking are independent loops, so a slow
 * stage delays its own output but never the captions in front of it, and work
 * that is waiting costs disk space, not memory.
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

  protected toRefine: Pending[] = []
  protected refining = false
  protected reused = 0
  /** Computing time per second of refined audio. */
  protected refineLoad = 0
  protected vocabulary: string[] = []
  protected lastProbe = 0
  protected toTranslate: Pending[] = []
  protected translating = false
  protected liveAbort: AbortController | null = null
  protected live = newLive(0)
  /** Complete translation of an open sentence, made during the pause after it. */
  protected guess: { id: number; text: string; tgt: Promise<string | null> } | null = null
  /** Second pass over an open sentence, made during the pause after it: what the stream had written, and the better text. */
  protected early: { id: number; src: string; text: string | null; settled: boolean } | null = null
  /** Hears what the other two disagree on. */
  protected judge: Refiner | null = null
  protected judgeLoad = 0
  /** Share of looks for a sentence end that found one, recent ones counting more, and how many were left out since the last. */
  protected probeYield = 0.35
  protected probesSkipped = 0
  protected liveAgain = 0
  /** Characters of translation per character of speech, learned from finished captions. */
  protected growth = 0
  protected onGpu = false
  protected refineOnGpu = false
  protected conversation: (Turn & { id: number })[] = []
  protected unlabelled: Segment[] = []
  protected labelled: Segment[] = []
  /** All captions with a speaker, for the comparison at the end. */
  protected captions: Segment[] = []
  protected speechAt: number[] = []
  protected tracking = false
  protected speakersFlushed: (() => void) | null = null

  protected nextId = 1
  protected lastCutEnd = 0
  /** The recording is complete, so quality matters more than speed. */
  protected finishing = false
  private ending: Promise<void> | null = null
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
      await initialize()
      const gpu = await findGpu(cfg.devices.stream)
      this.onGpu = gpu !== null
      const threads = Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 3)))
      await this.loadModels(cfg, gpu, threads)
      this.setTerms(cfg.terms)
      this.reader = await RecordingReader.open(cfg.wavPath, cfg.startOffsetMs)
      if (this.stopped) return
      this.keptUpAt = performance.now()
      this.emit({ type: 'state', state: 'running' })
      for (const segment of cfg.unfinished) {
        if (segment.spk === undefined) this.unlabelled.push(segment)
        if (!segment.done) this.resumeCaption(segment)
      }
      void this.refineLoop()
      if (cfg.models.diar) void this.followSpeakers(cfg.models.diar, gpu, threads)
      this.following = this.follow()
      // The end of this loop is the end of all captions. Without anyone waiting for it, it would go unnoticed.
      this.following.catch((e: Error) => !this.finishing && this.emit({ type: 'state', state: 'error', code: 'engine-crash', detail: e.message }))
    } catch (e) {
      const err = e as EngineError
      this.emit({ type: 'state', state: 'error', code: err.code ?? 'model-load', detail: err.message })
      await this.dispose()
    }
  }

  /** An earlier engine recognised this caption but did not finish it. */
  protected resumeCaption(segment: Segment): void {
    this.toRefine.push({ segment, refineFrom: segment.t0, from: segment.t0, settled: false, refined: null, sure: 0, endedAt: performance.now() })
  }

  protected async loadTranslator(cfg: EngineStart, threads: number, lanes = 1): Promise<void> {
    if (!cfg.models.mt || cfg.srcLang === cfg.tgtLang) return
    const mtGpu = await findGpu(cfg.devices.mt)
    // Chinese needs fewer characters than English. The lecture itself corrects this.
    this.growth = cfg.tgtLang === 'zh' ? 0.42 : 3.6
    this.mt = new Translator({
      helperPath: cfg.helperPath,
      serverPath: cfg.llamaServerPath,
      modelPath: cfg.models.mt,
      device: mtGpu?.name ?? null,
      threads: mtGpu ? 2 : threads,
      lanes: mtGpu ? lanes : 1,
      srcLang: cfg.srcLang,
      tgtLang: cfg.tgtLang,
      terse: !mtGpu,
      onRestart: (d) => this.emit({ type: 'notice', code: 'translator-restart', detail: d }),
      onFatal: (d) => this.emit({ type: 'notice', code: 'translator-start', detail: d })
    })
  }

  protected async loadRefiner(cfg: EngineStart, threads: number): Promise<void> {
    const gpu = await findGpu(cfg.devices.refine)
    this.refineOnGpu = gpu !== null
    this.refiner = await Refiner.load(cfg.models.refine!, gpu, cfg.srcLang, threads)
    if (!cfg.batch && cfg.models.wording) this.judge = await Refiner.load(cfg.models.wording, gpu, cfg.srcLang, threads)
  }

  protected async loadModels(cfg: EngineStart, gpu: BackendInfo | null, threads: number): Promise<void> {
    await this.loadTranslator(cfg, threads)
    const jobs: Promise<unknown>[] = [
      coded('model-load', Vad.load(cfg.models.vad)).then((v) => (this.vad = v)),
      coded('model-load', StreamRecognizer.load(cfg.models.stream, gpu, cfg.srcLang, threads)).then((a) => (this.asr = a))
    ]
    if (cfg.models.refine) {
      jobs.push(coded('model-load', this.loadRefiner(cfg, threads)))
    }
    if (this.mt && !cfg.translateLater) jobs.push(coded('translator-start', this.mt.start()))
    const results = await Promise.allSettled(jobs)
    const bad = results.find((r) => r.status === 'rejected')
    if (bad) throw (bad as PromiseRejectedResult).reason
  }

  setTerms(terms: GlossaryTerm[]): void {
    this.cfg.terms = terms
    const vocab = [...new Set(terms.map((t) => t.src.trim()).filter((s) => s.length > (/[\u3400-\u9fff]/.test(s) ? 1 : 2)))].slice(0, MAX_VOCABULARY)
    this.vocabulary = vocab
    if (this.asr) this.asr.vocabulary = vocab
    if (this.refiner) this.refiner.vocabulary = vocab
  }

  /** What the models had to do so far, for benchmarks. */
  get work(): Record<string, Record<string, number>> {
    return { refine: { ...this.refiner?.work }, judge: { ...this.judge?.work }, translate: { ...this.mt?.work, reused: this.reused } }
  }

  setEco(eco: boolean): void {
    if (this.cfg) this.cfg.eco = eco
  }

  /** Complete the open sentence as soon as everything recorded so far has been read. */
  settle(): void {
    this.settling = true
  }

  /** Process the rest of the recording, then release all resources. Asked twice when a recording is stopped: once it is closed and once its process has ended. */
  finish(): Promise<void> {
    return (this.ending ??= this.end())
  }

  private async end(): Promise<void> {
    this.finishing = true
    await this.starting
    await this.following
    // The models could not be loaded, so nothing is complete.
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
        // A single failure costs a moment. More of them mean that the model or the graphics card is gone, and to go on
        // would skip the lecture without a word. A new engine hears it again from the last caption.
        if (++failures >= FAILURES_MAX) throw e
        if (failures === 1) this.emit({ type: 'notice', code: 'engine-crash', detail: (e as Error).message })
        if (this.asr.active) await this.asr.end().catch(() => {})
      }
      this.report()
      // Nobody is waiting for live text any more: let the second pass keep up.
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

  /** Everything before this point has become captions, so a new engine can continue here. */
  protected get safeMs(): number {
    // Text that is not a caption yet would be lost in a crash, so continue before it.
    const open = this.segmenter.pending.length > 0 || this.asr.active
    return open ? this.cfg.startOffsetMs + this.lastCutEnd : this.reader.posMs
  }

  protected async closeSentence(): Promise<void> {
    await this.feedAsr(true)
    this.accept(await this.asr.end())
    for (let c = this.segmenter.flush(); c; c = this.segmenter.flush()) this.finishSentence(c)
    this.clearLive()
    if (this.tracking) await new Promise<void>((r) => (this.speakersFlushed = r))
  }

  /** Recognition is over and its memory free again: now translate everything. */
  protected async startTranslating(): Promise<void> {
    while (this.refining && !this.stopped) await sleep(20)
    this.asr?.dispose()
    this.refiner?.dispose()
    this.judge?.dispose()
    this.refiner = this.judge = null
    this.cfg.translateLater = false
    // Says why nothing else is heard from here for a while.
    this.emit({ type: 'state', state: 'loading' })
    await this.mt?.start().catch((e: Error) => {
      this.emit({ type: 'state', state: 'error', code: 'translator-start', detail: e.message })
      throw e
    })
    void this.translateLoop()
  }

  /** Speaker tracking works on what recognition has already read. */
  protected async followSpeakers(modelPath: string, gpu: BackendInfo | null, threads: number): Promise<void> {
    const startMs = Math.max(0, Math.min(this.cfg.startOffsetMs, ...this.unlabelled.map((s) => s.t0)))
    this.tracking = true
    try {
      const d = await Diarizer.load({
        modelPath,
        voicePath: this.cfg.models.voice,
        gpu,
        threads: Math.min(threads, 2),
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
        // Whole seconds in a file: the blocks the model hears must not depend on how fast the computer was, or every run finds other speakers.
        if (room < (this.cfg.batch && !this.speakersFlushed ? 1000 : 160)) {
          if (this.speakersFlushed) {
            await d.flush()
            this.label(d.throughMs + 1000)
            // Also after a lecture; a pause ends here as well, and then more is to come.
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

  /** Name the speaker of every caption that speaker tracking has passed. */
  protected label(throughMs: number): void {
    if (!this.diarizer) return
    const ready = this.unlabelled.filter((s) => s.t1 <= throughMs)
    this.unlabelled = this.unlabelled.filter((s) => s.t1 > throughMs)
    this.labelled = [...this.labelled, ...ready].filter((s) => s.t1 > throughMs - RELABEL_MS || ready.includes(s))
    if (!this.labelled.length) return
    const turns = this.diarizer.turns
    for (const s of this.labelled) {
      const { spk, mixed } = speakerOf(turns, s.t0, s.t1)
      // A later look may know who it was, but never forgets.
      if ((s.spk === spk && s.mixed === mixed) || (s.spk && !spk)) continue
      Object.assign(s, { spk, mixed })
      this.emit({ type: 'segment', segment: { ...s } })
    }
  }

  /** Everything has been heard: compare every caption with all voices of the recording once more. */
  protected async recheck(d: Diarizer): Promise<void> {
    const { captions } = this
    for (const c of captions) if (c.spk) c.spk = d.current(c.spk)
    const moved = await recheckSpeakers(captions, async (t0, t1) => {
      // A day of sound takes minutes here, and an engine that says nothing for long is taken for a stuck one.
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
    // Only the speaker model reads this list and shortens it.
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
    await this.feedAsr(false)
    this.advance()
    await this.maintainStream()
  }

  protected async feedAsr(force: boolean): Promise<void> {
    // While behind, decode bigger blocks: fewer calls catch up faster.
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

  protected accept(tokens: ReturnType<Segmenter['pending']['slice']>): void {
    if (!tokens.length) return
    this.segmenter.push(tokens)
    this.showLive()
  }

  protected advance(): void {
    for (;;) {
      const cut = this.segmenter.next(this.asr.decodedMs, this.vad.silenceMs)
      if (!cut) break
      this.finishSentence(cut)
      this.showLive()
    }
    if (this.probeDue || this.earlyDue) void this.refineLoop()
    if (this.paused && this.live.src !== this.live.translated) void this.translateLoop()
  }

  /** A full stop or a moment of silence: the open text may well be a whole sentence. */
  protected get paused(): boolean {
    return SENTENCE_END.test(this.segmenter.text) || this.segmenter.quietMs(this.asr.decodedMs, this.vad.silenceMs) >= SPECULATE_MS
  }

  /**
   * A processor needs a second or more for the second pass and the translation, and the pause that ends a
   * sentence is only recognised after 0.4 to 0.6 s. So start in the pause; if the speaker goes on, the result is dropped.
   */
  protected get earlyDue(): boolean {
    const { text } = this.segmenter
    return (
      this.refiner !== null &&
      !this.refineOnGpu &&
      !this.cfg.eco &&
      !this.finishing &&
      this.lagMs < CPU_LIVE_LAG_MS &&
      this.refineLoad <= REFINE_LOAD_MAX &&
      units(text).length > 2 &&
      this.early?.src !== text &&
      this.segmenter.quietMs(this.asr.decodedMs, this.vad.silenceMs) >= SPECULATE_MS
    )
  }

  /**
   * Whether the processor is fast enough to look for sentence ends as well. Also on battery: it is a small part
   * of the work, and without it sentences get long and their translation takes twice as long to arrive.
   */
  protected get canProbe(): boolean {
    return this.lagMs < CPU_LIVE_LAG_MS && this.refineLoad > 0 && this.refineLoad < PROBE_LOAD_MAX
  }

  protected doubtful(stream: string, second: string): boolean {
    return (
      this.judge !== null && !this.cfg.eco && !this.finishing && this.lagMs < CPU_LIVE_LAG_MS && this.judgeLoad < DOUBT_LOAD_MAX &&
      units(second).length > 0 && distance(stream, second) >= DOUBT
    )
  }

  /** The third model's words, unless they are worse than none. */
  protected async ask(audio: Float32Array, second: string): Promise<string> {
    const began = performance.now()
    const third = await this.judge!.run(audio)
    const load = (performance.now() - began) / (audio.length / 16)
    this.judgeLoad = this.judgeLoad ? this.judgeLoad + (load - this.judgeLoad) * 0.3 : load
    return chooseTranscript(second, third)
  }

  protected async hearEarly(): Promise<void> {
    const first = this.segmenter.pending[0]
    const early = (this.early = { id: this.nextId, src: this.segmenter.text, text: null as string | null, settled: false as boolean })
    const from = Math.max(this.lastCutEnd, first.t0 - TOKEN_DELAY_MAX_MS)
    const last = this.segmenter.pending[this.segmenter.pending.length - 1]
    try {
      const audio = this.history.slice(from, Math.min(this.nowMs, last.t1 + 200))
      const second = await this.refiner!.run(audio)
      // Only the words as they stand are worth more time; if the speaker went on, all this is for nothing.
      const third = this.segmenter.text === early.src && this.doubtful(early.src, second) ? await this.ask(audio, second) : second
      early.settled = true
      early.text = chooseTranscript(early.src, third)
    } catch {
      early.text = early.src
    }
    void this.translateLoop()
  }

  protected get probeDue(): boolean {
    const p = this.segmenter.pending
    return (
      this.refiner !== null &&
      (this.refineOnGpu ? this.finishing || this.lagMs < SHED_MS : this.canProbe) &&
      p.length > 0 &&
      p[p.length - 1].t1 - p[0].t0 >= PROBE_FROM_MS &&
      this.nowMs - this.lastProbe >= (this.cfg.eco && this.refineOnGpu ? PROBE_EVERY_ECO_MS : PROBE_EVERY_MS)
    )
  }

  /**
   * The streaming model rarely writes full stops when a lecturer does not pause.
   * The refiner does, so let it read the unfinished text, and cut where it sees
   * a sentence end. Its text for that sentence is reused as the final text.
   */
  protected async probe(): Promise<void> {
    this.lastProbe = this.nowMs
    if (this.probeYield < PROBE_WORTH && !this.finishing && this.probesSkipped < PROBE_SKIP) {
      this.probesSkipped++
      return
    }
    this.probesSkipped = 0
    const first = this.segmenter.pending[0]
    const from = Math.max(this.lastCutEnd, first.t0 - TOKEN_DELAY_MAX_MS)
    const text = await this.refiner!.run(this.history.slice(from, this.nowMs))
    if (this.segmenter.pending[0] !== first) return
    const end = lastInnerSentenceEnd(text)
    const head = text.slice(0, Math.max(0, end)).trim()
    const cut = end < 0 ? null : this.segmenter.cutAfter(locateBoundary(this.segmenter.pending, head, text.slice(end)))
    this.probeYield += ((cut ? 1 : 0) - this.probeYield) * 0.1
    if (!cut) return
    this.finishSentence(cut, head)
    this.showLive()
  }

  /** Sleep in silence and renew long streams so memory and latency stay flat. */
  protected async maintainStream(): Promise<void> {
    if (!this.asr.active) return
    const empty = this.segmenter.pending.length === 0
    const asleep = empty && !this.vad.near && this.vad.silenceMs > SLEEP_AFTER_MS
    const pauseRenew = empty && this.asr.ageMs > RENEW_SOFT_MS && this.vad.silenceMs > 256
    const forced = this.asr.ageMs > RENEW_HARD_MS
    if (!asleep && !pauseRenew && !forced) return
    await this.feedAsr(true)
    this.accept(await this.asr.end())
    for (let c = this.segmenter.flush(); c; c = this.segmenter.flush()) this.finishSentence(c)
    this.lastCutEnd = Math.max(this.lastCutEnd, asleep ? 0 : this.nowMs)
    if (!asleep) await this.asr.begin(this.nowMs)
  }

  // ---- sentence -> refined text -> translation ----------------------------

  protected finishSentence(cut: Cut, refined: string | null = null): void {
    if (!units(cut.text).length) return
    const from = Math.max(this.lastCutEnd, cut.t0 - TOKEN_DELAY_MAX_MS)
    let to: number
    if (cut.nextT0 !== null) {
      // The gap between both words lies before the (late) start of the next token.
      const hi = cut.nextT0 - 80
      to = this.history.quietest(Math.max(from, Math.min(cut.lastT0 - 100, hi - 450)), hi, cut.nextT0 - TOKEN_DELAY_MS)
    } else to = Math.min(this.nowMs, cut.t1 + 200)
    this.lastCutEnd = to
    // Until the final translation is ready, keep showing the live one.
    const draft = this.live.id === this.nextId ? this.live.hypothesis : ''
    const segment: Segment = {
      id: this.nextId++,
      t0: Math.round(this.cfg.startOffsetMs + Math.max(from, cut.t0 - TOKEN_DELAY_MS)),
      t1: Math.round(this.cfg.startOffsetMs + to),
      src: cut.text,
      tgt: draft,
      done: false
    }
    this.live = newLive(this.nextId)
    this.emit({ type: 'segment', segment: { ...segment } })
    const job: Pending = {
      segment,
      refineFrom: refined === null ? this.cfg.startOffsetMs + from : null,
      from: this.cfg.startOffsetMs + from,
      settled: false,
      refined,
      sure: cut.sure,
      endedAt: performance.now()
    }
    if (this.cfg.models.diar) {
      this.unlabelled.push(segment)
      this.captions.push(segment)
    }
    this.toRefine.push(job)
    void this.refineLoop()
  }

  /**
   * Hearing a sentence again always pays in accuracy. Without the computing
   * time or the power for all of them, leave out those the stream was sure of:
   * skipping 28 % of the audio this way costs 0.5 points of word error rate,
   * skipping at random 1.4.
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
      // Whatever happens, the sentence goes on as the stream heard it, and the loop is not left with `refining` set.
      if (job) await this.refine(job).catch((e: Error) => this.emit({ type: 'notice', code: 'refine-failed', detail: e.message }))
      if (!job) {
        if (this.probeDue) await this.probe().catch(() => {})
        else if (this.earlyDue) await this.hearEarly()
        else break
        continue
      }
      this.toTranslate.push(job)
      if (!this.guessed(job.segment)) this.liveAbort?.abort()
      void this.translateLoop()
    }
    this.refining = false
    this.checkIdle()
  }

  /** Hears one sentence again, unless there is no time for it. */
  protected async refine(job: Pending): Promise<void> {
    // Skip refinement when the machine cannot keep up; the draft text is usable.
    const { early } = this
    if (early?.text && early.id === job.segment.id && early.src === job.segment.src) {
      job.refined = early.text
      job.settled = early.settled
    }
    else if (this.refiner && job.refineFrom !== null && this.worthRefining(job)) {
      const audio = await this.reader.slice(job.refineFrom, job.segment.t1)
      const began = performance.now()
      if (audio.length > 4000) {
        job.refined = await this.refiner.run(audio).catch(() => null)
        const load = (performance.now() - began) / (audio.length / 16)
        this.refineLoad = this.refineLoad ? this.refineLoad + (load - this.refineLoad) * 0.3 : load
      }
    }
    if (job.refined !== null) {
      const chosen = chooseTranscript(job.segment.src, job.refined)
      const terms = this.refiner?.takesTerms ? [] : this.vocabulary
      const stream = job.segment.src
      const put = (text: string): void => {
        job.segment.src = terms.length ? restoreTerms(stream, text, terms) : text
        this.emit({ type: 'segment', segment: { ...job.segment } })
      }
      put(chosen)
      if (!job.settled && !this.toRefine.length && this.doubtful(stream, job.refined)) {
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
      // A sentence may have arrived during the await, when nobody else was allowed to start this loop.
      else if (!(await this.translateLive()) && !this.toTranslate.length) break
    }
    this.translating = false
    this.checkIdle()
  }

  /**
   * Sentences translated before a caption, for context. The list grows at its
   * end and is only cut now and then: as long as its start stays the same, the
   * translator does not have to read it again.
   */
  protected context(id: number, c = this.conversation): Turn[] {
    const last = c[c.length - 1]
    // A caption that was put off belongs further back.
    if (last && last.id >= id) return c.filter((t) => t.id < id).slice(-CONTEXT_KEEP)
    return c
  }

  protected remember(id: number, src: string, tgt: string, c = this.conversation): void {
    if (!tgt || (c.length && c[c.length - 1].id >= id)) return
    c.push({ id, src, tgt })
    const size = c.reduce((n, t) => n + t.src.length + t.tgt.length, 0)
    if (c.length > CONTEXT_MAX || size > CONTEXT_MAX_CHARS) c.splice(0, c.length - CONTEXT_KEEP)
  }

  /** Whether this caption was translated word for word while it was still open. */
  protected guessed(s: Segment): boolean {
    return this.guess?.id === s.id && this.guess.text === stripFillers(s.src)
  }

  protected async translateFinal(job: Pending, lane = 0, conversation = this.conversation): Promise<void> {
    const { segment } = job
    const text = stripFillers(segment.src)
    if (!this.mt) segment.tgt = ''
    else if (!units(text).length) segment.tgt = ''
    else {
      try {
        const guess = this.guessed(segment) ? await this.guess!.tgt : null
        if (guess) this.reused++
        segment.tgt =
          guess ??
          (await this.mt.translate({
            text,
            background: '',
            history: this.context(segment.id, conversation),
            terms: matchTerms(text, this.cfg.terms),
            // What is on screen until then. Much of it is right and only has to be checked.
            draft: segment.tgt,
            lane
          }))
        if (text.length >= 20 && segment.tgt) this.growth += (segment.tgt.length / text.length - this.growth) * 0.15
        this.remember(segment.id, text, segment.tgt, conversation)
      } catch (e) {
        // Said once when it stopped for good.
        if (!this.mt.failed) this.emit({ type: 'notice', code: 'translator-restart', detail: (e as Error).message })
      }
    }
    segment.done = true
    this.emit({ type: 'segment', segment: { ...segment } })
    this.latencies = [...this.latencies.slice(-20), performance.now() - job.endedAt]
  }

  // ---- live caption -------------------------------------------------------

  protected showLive(): void {
    const src = this.segmenter.text
    if (this.live.id !== this.nextId) {
      this.live = newLive(this.nextId)
    }
    if (src === this.live.src) return
    this.live.src = src
    this.emitLive()
    if (src) void this.translateLoop()
  }

  protected emitLive(): void {
    const { id, src, stable, hypothesis, cut } = this.live
    if (!src) return this.clearLive()
    this.emit({
      type: 'live',
      caption: {
        id,
        t0: this.cfg.startOffsetMs + Math.max(0, (this.segmenter.pending[0]?.t0 ?? this.nowMs) - TOKEN_DELAY_MS),
        src,
        tgtStable: stable,
        tgtTentative: cut !== null ? hypothesis.slice(stable.length, Math.max(stable.length, cut)) : maskTail(hypothesis.slice(stable.length))
      }
    })
  }

  protected clearLive(): void {
    this.emit({ type: 'live', caption: null })
  }

  /**
   * Translate the unfinished sentence. Whatever two consecutive attempts agree
   * on is locked and forced as the start of the next one, so text on screen
   * grows instead of being rewritten.
   */
  protected async translateLive(): Promise<boolean> {
    const live = this.live
    if (!this.mt || !this.cfg.liveTranslation || this.finishing) return false
    if (this.lagMs > (this.onGpu ? SHED_MS : CPU_LIVE_LAG_MS)) return false
    const { paused } = this
    if (!paused && performance.now() < this.liveAgain) return false
    const early = this.early?.id === live.id && this.early.src === live.src ? this.early : null
    // The better text is on its way; translating the other one now would only be in its way.
    if (paused && (this.earlyDue || (early && !early.text))) return false
    const text = stripFillers(paused ? (early?.text ?? live.src) : dropOpenWord(live.src))
    const grown = units(text).length - units(live.translated).length
    if (units(text).length < 3 || text === live.translated) return false
    if (!paused && grown < (CLAUSE_END.test(text) ? 2 : this.onGpu ? LIVE_WORDS_GPU : this.cfg.eco ? LIVE_WORDS_CPU_ECO : LIVE_WORDS_CPU)) return false
    // Half of what is not settled yet would be hidden (maskTail), so a draft ends there. In a pause the sentence is probably complete.
    const from = live.stable.length
    const half = Math.max(0, Math.floor((this.growth * text.length - from) / 2))
    const chars = paused ? 0 : Math.max(LIVE_CHARS_MIN, half)
    const ac = (this.liveAbort = new AbortController())
    const began = performance.now()
    try {
      const request = this.mt.translate({
        text,
        background: '',
        history: this.context(live.id),
        terms: matchTerms(text, this.cfg.terms),
        prefix: live.stable,
        draft: live.hypothesis.slice(live.stable.length),
        chars,
        // A pause may make this the final text.
        slack: paused ? 0 : LIVE_SLACK,
        // Saves a little more, but text comes almost a second later.
        frugal: !paused && !!this.cfg.eco,
        signal: ac.signal
      })
      if (paused) this.guess = { id: live.id, text, tgt: request.catch(() => null) }
      const out = await request
      if (this.live !== live) return true
      live.translated = text
      const body = out.replace(/[。.!！?？…，,、\s]+$/u, '')
      const agreed = commonPrefix(live.hypothesis, body)
      if (agreed.length > live.stable.length) live.stable = agreed
      live.hypothesis = body.startsWith(live.stable) ? body : live.stable
      live.cut = chars > 0 && out.length - from >= chars ? from + half : null
      this.emitLive()
      return true
    } catch {
      // Aborted by a finished sentence, or the translator is restarting.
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
    // A backlog is normal after loading or a restart; it only means trouble when it stays.
    if (lag < 3000 && queue < 4) this.keptUpAt = now
    if (!this.warnedSlow && !this.finishing && now - this.keptUpAt > SLOW_AFTER_MS) {
      this.warnedSlow = true
      this.emit({ type: 'notice', code: 'slow-hardware' })
    }
  }
}
