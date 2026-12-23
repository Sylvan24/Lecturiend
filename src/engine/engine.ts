import os from 'node:os'
import { initialize, type BackendInfo } from 'transcribe-cpp'
import type { EngineEvent, EngineStart, ErrorCode, GlossaryTerm, Segment } from '../shared/types'
import { AudioHistory } from './audio'
import { Diarizer, speakerOf } from './diarizer'
import { findGpu, Refiner, StreamRecognizer, Vad } from './recognizer'
import { RecordingReader, toFloat } from './recording'
import { lastInnerSentenceEnd, locateBoundary, Segmenter, type Cut } from './segmenter'
import { chooseTranscript, commonPrefix, dropOpenWord, maskTail, matchTerms, stripFillers, units } from './text'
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
const PROBE_EVERY_MS = 2000
const PROBE_EVERY_ECO_MS = 4000
/** Further behind than this, optional work is dropped until recognition has caught up. */
const SHED_MS = 8000
/**
 * Live translation rests this many times as long as it worked. On a processor it
 * competes with recognition, so it gets at most half of the time.
 */
const REST_GPU = 0
const REST_CPU = 1
const REST_ECO = 2
/** On a processor, live translation waits while recognition is behind by more than this. */
const CPU_LIVE_LAG_MS = 1000
/** Context for translation grows to this many sentences, then only the last few are kept. */
const CONTEXT_MAX = 16
const CONTEXT_KEEP = 4
const CONTEXT_MAX_CHARS = 5000
/** With more finished sentences waiting than this, the newest is translated first. */
const TRANSLATE_NEWEST_FROM = 4
const IDLE_POLL_MS = 20
/** Speakers of captions this recent are corrected when more is known. */
const RELABEL_MS = 60_000
/** Behind for this long means the computer is too slow. */
const SLOW_AFTER_MS = 40_000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface Pending {
  segment: Segment
  /** Where in the recording the second recognition pass starts, or null for none. */
  refineFrom: number | null
  refined: string | null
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
  private cfg!: EngineStart
  private reader!: RecordingReader
  private vad!: Vad
  private asr!: StreamRecognizer
  private refiner: Refiner | null = null
  private mt: Translator | null = null
  private diarizer: Diarizer | null = null
  private history = new AudioHistory(90)
  private segmenter = new Segmenter()

  private lagMs = 0
  private starting: Promise<void> | null = null
  private following: Promise<void> | null = null
  private vadRest = new Float32Array(0)
  private asrRest: Float32Array[] = []
  private asrRestMs = 0

  private toRefine: Pending[] = []
  private refining = false
  private lastProbe = 0
  private toTranslate: Pending[] = []
  private translating = false
  private liveAbort: AbortController | null = null
  private live = { id: 0, src: '', translated: '', hypothesis: '', stable: '' }
  private liveAgain = 0
  private onGpu = false
  private conversation: (Turn & { id: number })[] = []
  private unlabelled: Segment[] = []
  private labelled: Segment[] = []
  private speechAt: number[] = []
  private tracking = false
  private speakersFlushed: (() => void) | null = null

  private nextId = 1
  private lastCutEnd = 0
  /** The recording is complete, so quality matters more than speed. */
  private finishing = false
  private settling = false
  private stopped = false
  private speaking = false
  private latencies: number[] = []
  private lastStats = 0
  private warnedSlow = false
  private keptUpAt = performance.now()
  private idle: (() => void)[] = []

  constructor(private readonly emit: (e: EngineEvent) => void) {}

  start(cfg: EngineStart): Promise<void> {
    return (this.starting = this.load(cfg))
  }

  private async load(cfg: EngineStart): Promise<void> {
    this.cfg = cfg
    this.nextId = cfg.firstSegmentId
    this.emit({ type: 'state', state: 'loading' })
    try {
      await initialize()
      const gpu = await findGpu(cfg.gpuUuid)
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
        if (!segment.done) this.toRefine.push({ segment, refineFrom: segment.t0, refined: null, endedAt: performance.now() })
      }
      void this.refineLoop()
      if (cfg.models.diar) void this.followSpeakers(cfg.models.diar, gpu, threads)
      this.following = this.follow()
    } catch (e) {
      const err = e as EngineError
      this.emit({ type: 'state', state: 'error', code: err.code ?? 'model-load', detail: err.message })
      await this.dispose()
    }
  }

  private async loadModels(cfg: EngineStart, gpu: BackendInfo | null, threads: number): Promise<void> {
    if (cfg.models.mt && cfg.srcLang !== cfg.tgtLang) {
      this.mt = new Translator({
        helperPath: cfg.helperPath,
        serverPath: cfg.llamaServerPath,
        modelPath: cfg.models.mt,
        device: gpu?.name ?? null,
        threads: gpu ? 2 : threads,
        srcLang: cfg.srcLang,
        tgtLang: cfg.tgtLang,
        terse: !gpu,
        onRestart: (d) => this.emit({ type: 'notice', code: 'translator-restart', detail: d }),
        onFatal: (d) => this.emit({ type: 'notice', code: 'translator-start', detail: d })
      })
    }
    const jobs: Promise<unknown>[] = [
      coded('model-load', Vad.load(cfg.models.vad)).then((v) => (this.vad = v)),
      coded('model-load', StreamRecognizer.load(cfg.models.stream, gpu, cfg.srcLang, threads)).then((a) => (this.asr = a))
    ]
    if (cfg.models.refine) {
      jobs.push(coded('model-load', Refiner.load(cfg.models.refine, gpu, cfg.srcLang)).then((r) => (this.refiner = r)))
    }
    if (this.mt && !cfg.translateLater) jobs.push(coded('translator-start', this.mt.start()))
    const results = await Promise.allSettled(jobs)
    const bad = results.find((r) => r.status === 'rejected')
    if (bad) throw (bad as PromiseRejectedResult).reason
  }

  setTerms(terms: GlossaryTerm[]): void {
    this.cfg.terms = terms
    const vocab = [...new Set(terms.map((t) => t.src.trim()).filter((s) => s.length > 2))].slice(0, MAX_VOCABULARY)
    if (this.asr) this.asr.vocabulary = vocab
    if (this.refiner) this.refiner.vocabulary = vocab
  }

  setEco(eco: boolean): void {
    if (this.cfg) this.cfg.eco = eco
  }

  /** Complete the open sentence as soon as everything recorded so far has been read. */
  settle(): void {
    this.settling = true
  }

  /** Process the rest of the recording, then release all resources. */
  async finish(): Promise<void> {
    this.finishing = true
    await this.starting
    await this.following
    await this.dispose()
    this.emit({ type: 'state', state: 'idle' })
  }

  private async follow(): Promise<void> {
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
        await sleep(IDLE_POLL_MS)
        continue
      }
      const f = toFloat(pcm)
      this.history.push(f)
      try {
        await this.process(f)
      } catch (e) {
        this.emit({ type: 'notice', code: 'engine-crash', detail: (e as Error).message })
        if (this.asr.active) await this.asr.end().catch(() => {})
      }
      this.report()
      // Nobody is waiting for live text any more: let the second pass keep up.
      while (this.finishing && this.refining && !this.stopped) await sleep(5)
    }
    if (this.stopped) return
    await this.closeSentence()
    if (this.cfg.translateLater) await this.startTranslating()
    await new Promise<void>((r) => {
      this.idle.push(r)
      this.checkIdle()
    })
    this.lastStats = 0
    this.report()
  }

  private async closeSentence(): Promise<void> {
    await this.feedAsr(true)
    this.accept(await this.asr.end())
    for (let c = this.segmenter.flush(); c; c = this.segmenter.flush()) this.finishSentence(c)
    this.clearLive()
    if (this.tracking) await new Promise<void>((r) => (this.speakersFlushed = r))
  }

  /** Recognition is over and its memory free again: now translate everything. */
  private async startTranslating(): Promise<void> {
    while (this.refining && !this.stopped) await sleep(20)
    this.asr.dispose()
    this.refiner?.dispose()
    this.refiner = null
    this.cfg.translateLater = false
    await this.mt?.start()
    void this.translateLoop()
  }

  /** Speaker tracking works on what recognition has already read. */
  private async followSpeakers(modelPath: string, gpu: BackendInfo | null, threads: number): Promise<void> {
    const startMs = Math.max(0, Math.min(this.cfg.startOffsetMs, ...this.unlabelled.map((s) => s.t0)))
    this.tracking = true
    try {
      const d = await Diarizer.load({
        modelPath,
        voicePath: this.cfg.models.voice,
        gpu,
        threads: Math.min(threads, 2),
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
        if (room < 160) {
          if (this.speakersFlushed) {
            await d.flush()
            this.label(d.throughMs + 1000)
            this.speakersFlushed()
            this.speakersFlushed = null
          } else await sleep(60)
          continue
        }
        const from = heard
        heard += room
        const speech = from < this.cfg.startOffsetMs || this.speechAt.some((t) => t >= from && t <= heard + 100)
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
  private label(throughMs: number): void {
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

  private checkIdle(): void {
    if (this.toRefine.length || this.refining || this.toTranslate.length || this.translating) return
    this.idle.splice(0).forEach((f) => f())
  }

  async dispose(): Promise<void> {
    this.stopped = true
    this.liveAbort?.abort()
    this.mt?.stop()
    await this.reader?.close().catch(() => {})
    this.asr?.dispose()
    this.refiner?.dispose()
    this.vad?.dispose()
  }

  private get nowMs(): number {
    return this.history.endMs
  }

  // ---- audio -> tokens ----------------------------------------------------

  private async process(f: Float32Array): Promise<void> {
    const joined = new Float32Array(this.vadRest.length + f.length)
    joined.set(this.vadRest)
    joined.set(f, this.vadRest.length)
    const whole = joined.length - (joined.length % VAD_BLOCK)
    if (whole) await this.vad.feed(joined.subarray(0, whole))
    this.vadRest = joined.slice(whole)
    if (this.vad.near) this.speechAt.push(this.reader.posMs)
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

  private async feedAsr(force: boolean): Promise<void> {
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

  private accept(tokens: ReturnType<Segmenter['pending']['slice']>): void {
    if (!tokens.length) return
    this.segmenter.push(tokens)
    this.showLive()
  }

  private advance(): void {
    for (;;) {
      const cut = this.segmenter.next(this.asr.decodedMs, this.vad.silenceMs)
      if (!cut) break
      this.finishSentence(cut)
      this.showLive()
    }
    if (this.probeDue) void this.refineLoop()
  }

  private get probeDue(): boolean {
    const p = this.segmenter.pending
    return (
      this.refiner !== null &&
      (this.finishing || this.lagMs < SHED_MS) &&
      p.length > 0 &&
      p[p.length - 1].t1 - p[0].t0 >= PROBE_FROM_MS &&
      this.nowMs - this.lastProbe >= (this.cfg.eco ? PROBE_EVERY_ECO_MS : PROBE_EVERY_MS)
    )
  }

  /**
   * The streaming model rarely writes full stops when a lecturer does not pause.
   * The refiner does, so let it read the unfinished text, and cut where it sees
   * a sentence end. Its text for that sentence is reused as the final text.
   */
  private async probe(): Promise<void> {
    this.lastProbe = this.nowMs
    const first = this.segmenter.pending[0]
    const from = Math.max(this.lastCutEnd, first.t0 - TOKEN_DELAY_MAX_MS)
    const text = await this.refiner!.run(this.history.slice(from, this.nowMs))
    if (this.segmenter.pending[0] !== first) return
    const end = lastInnerSentenceEnd(text)
    if (end < 0) return
    const head = text.slice(0, end).trim()
    const cut = this.segmenter.cutAfter(locateBoundary(this.segmenter.pending, head, text.slice(end)))
    if (!cut) return
    this.finishSentence(cut, head)
    this.showLive()
  }

  /** Sleep in silence and renew long streams so memory and latency stay flat. */
  private async maintainStream(): Promise<void> {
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

  private finishSentence(cut: Cut, refined: string | null = null): void {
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
    this.live = { id: this.nextId, src: '', translated: '', hypothesis: '', stable: '' }
    this.emit({ type: 'segment', segment: { ...segment } })
    const job: Pending = {
      segment,
      refineFrom: refined === null ? this.cfg.startOffsetMs + from : null,
      refined,
      endedAt: performance.now()
    }
    if (this.cfg.models.diar) this.unlabelled.push(segment)
    this.toRefine.push(job)
    void this.refineLoop()
  }

  private async refineLoop(): Promise<void> {
    if (this.refining) return
    this.refining = true
    for (;;) {
      const job = this.toRefine.shift()
      if (!job) {
        if (!this.probeDue) break
        await this.probe().catch(() => {})
        continue
      }
      // Skip refinement when the machine cannot keep up; the draft text is usable.
      const behind = !this.finishing && (this.toRefine.length > 3 || this.lagMs > SHED_MS)
      if (this.refiner && job.refineFrom !== null && !behind) {
        const audio = await this.reader.slice(job.refineFrom, job.segment.t1)
        if (audio.length > 4000) job.refined = await this.refiner.run(audio).catch(() => null)
      }
      if (job.refined !== null) {
        job.segment.src = chooseTranscript(job.segment.src, job.refined)
        this.emit({ type: 'segment', segment: { ...job.segment } })
      }
      this.toTranslate.push(job)
      this.liveAbort?.abort()
      void this.translateLoop()
    }
    this.refining = false
    this.checkIdle()
  }

  private async translateLoop(): Promise<void> {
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
  private context(id: number): Turn[] {
    const c = this.conversation
    const last = c[c.length - 1]
    // A caption that was put off belongs further back.
    if (last && last.id >= id) return c.filter((t) => t.id < id).slice(-CONTEXT_KEEP)
    return c
  }

  private remember(id: number, src: string, tgt: string): void {
    const c = this.conversation
    if (!tgt || (c.length && c[c.length - 1].id >= id)) return
    c.push({ id, src, tgt })
    const size = c.reduce((n, t) => n + t.src.length + t.tgt.length, 0)
    if (c.length > CONTEXT_MAX || size > CONTEXT_MAX_CHARS) c.splice(0, c.length - CONTEXT_KEEP)
  }

  private async translateFinal(job: Pending): Promise<void> {
    const { segment } = job
    const text = stripFillers(segment.src)
    if (!this.mt) segment.tgt = ''
    else if (!units(text).length) segment.tgt = ''
    else {
      try {
        segment.tgt = await this.mt.translate({
          text,
          background: '',
          history: this.context(segment.id),
          terms: matchTerms(text, this.cfg.terms)
        })
        this.remember(segment.id, text, segment.tgt)
      } catch (e) {
        this.emit({ type: 'notice', code: 'translator-restart', detail: (e as Error).message })
      }
    }
    segment.done = true
    this.emit({ type: 'segment', segment: { ...segment } })
    this.latencies = [...this.latencies.slice(-20), performance.now() - job.endedAt]
  }

  // ---- live caption -------------------------------------------------------

  private showLive(): void {
    const src = this.segmenter.text
    if (this.live.id !== this.nextId) {
      this.live = { id: this.nextId, src: '', translated: '', hypothesis: '', stable: '' }
    }
    if (src === this.live.src) return
    this.live.src = src
    this.emitLive()
    if (src) void this.translateLoop()
  }

  private emitLive(): void {
    const { id, src, stable, hypothesis } = this.live
    if (!src) return this.clearLive()
    this.emit({
      type: 'live',
      caption: {
        id,
        t0: this.cfg.startOffsetMs + Math.max(0, (this.segmenter.pending[0]?.t0 ?? this.nowMs) - TOKEN_DELAY_MS),
        src,
        tgtStable: stable,
        tgtTentative: maskTail(hypothesis.slice(stable.length))
      }
    })
  }

  private clearLive(): void {
    this.emit({ type: 'live', caption: null })
  }

  /**
   * Translate the unfinished sentence. Whatever two consecutive attempts agree
   * on is locked and forced as the start of the next one, so text on screen
   * grows instead of being rewritten.
   */
  private async translateLive(): Promise<boolean> {
    const live = this.live
    if (!this.mt || !this.cfg.liveTranslation || this.finishing) return false
    if (this.lagMs > (this.onGpu ? SHED_MS : CPU_LIVE_LAG_MS) || performance.now() < this.liveAgain) return false
    const text = stripFillers(dropOpenWord(live.src))
    const grown = units(text).length - units(live.translated).length
    if (units(text).length < 3 || grown < 2) return false
    const ac = (this.liveAbort = new AbortController())
    const began = performance.now()
    try {
      const out = await this.mt.translate({
        text,
        background: '',
        history: this.context(live.id),
        terms: matchTerms(text, this.cfg.terms),
        prefix: live.stable,
        signal: ac.signal
      })
      if (this.live !== live) return true
      live.translated = text
      const body = out.replace(/[。.!！?？…，,、\s]+$/u, '')
      const agreed = commonPrefix(live.hypothesis, body)
      if (agreed.length > live.stable.length) live.stable = agreed
      live.hypothesis = body.startsWith(live.stable) ? body : live.stable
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

  private report(): void {
    const now = performance.now()
    if (now - this.lastStats < 1000) return
    this.lastStats = now
    const lag = this.lagMs
    // Text that is not a caption yet would be lost in a crash, so continue before it.
    const open = this.segmenter.pending.length > 0 || this.asr.active
    this.emit({
      type: 'progress',
      posMs: Math.round(open ? this.cfg.startOffsetMs + this.lastCutEnd : this.reader.posMs),
      endMs: Math.round(this.reader.posMs + lag)
    })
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
