import os from 'node:os'
import { initialize, type BackendInfo } from 'transcribe-cpp'
import type { EngineEvent, EngineStart, ErrorCode, GlossaryTerm, Segment } from '../shared/types'
import { AudioHistory, AudioSource, SAMPLE_RATE, WavWriter } from './audio'
import { findGpu, Refiner, StreamRecognizer, Vad } from './recognizer'
import { lastInnerSentenceEnd, locateBoundary, Segmenter, type Cut } from './segmenter'
import { chooseTranscript, commonPrefix, dropOpenWord, maskTail, matchTerms, stripFillers, units } from './text'
import { Translator } from './translator'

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

interface Pending {
  segment: Segment
  audio: Float32Array | null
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
 *   audio -> VAD -> streaming ASR -> segmenter -> refiner -> translator
 *                        |                                       ^
 *                        +---------- live translation -----------+
 *
 * Recognition, refinement and translation run as three independent loops, so a
 * slow stage delays its own output but never the captions in front of it.
 */
export class Engine {
  private cfg!: EngineStart
  private audio: AudioSource | null = null
  private vad!: Vad
  private asr!: StreamRecognizer
  private refiner: Refiner | null = null
  private mt: Translator | null = null
  private wav: WavWriter | null = null
  private history = new AudioHistory(90)
  private segmenter = new Segmenter()

  private inbox: Int16Array[] = []
  private inboxSamples = 0
  private pumping: Promise<void> | null = null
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
  private recent: string[] = []

  private nextId = 1
  private lastCutEnd = 0
  private capturing = false
  private stopped = false
  private latencies: number[] = []
  private dropped = 0
  private lastLevel = 0
  private lastStats = 0
  private peakSinceStart = 0
  private warnedSilent = false
  private warnedSlow = false
  private idle: (() => void)[] = []

  constructor(
    private readonly emit: (e: EngineEvent) => void,
    private readonly onSourceEnd?: () => void
  ) {}

  async start(cfg: EngineStart): Promise<void> {
    this.cfg = cfg
    this.nextId = cfg.firstSegmentId
    this.emit({ type: 'state', state: 'loading' })
    try {
      await initialize()
      const gpu = await findGpu(cfg.gpuUuid)
      const threads = Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 3)))
      await this.loadModels(cfg, gpu, threads)
      this.setTerms(cfg.terms)
      if (cfg.wavPath) {
        this.wav = await coded(
          'disk-write',
          WavWriter.create(cfg.wavPath, (e) => this.emit({ type: 'notice', code: 'disk-write', detail: e.message }))
        )
      }
      if (this.stopped) return
      this.resume()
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
    if (this.mt) jobs.push(coded('translator-start', this.mt.start()))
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

  setAudio(audio: EngineStart['audio']): void {
    this.cfg.audio = audio
    this.audio?.switchTo(audio)
  }

  resume(): void {
    if (this.stopped || this.capturing) return
    this.capturing = true
    this.audio = new AudioSource(this.cfg.helperPath, this.cfg.audio, {
      onPcm: (p) => this.onPcm(p),
      onNotice: (code, detail) => this.emit({ type: 'notice', code, detail }),
      onDropped: (n) => (this.dropped = n),
      onEnd: () => this.onSourceEnd?.()
    })
    this.audio.start()
    this.emit({ type: 'state', state: 'running' })
  }

  async pause(): Promise<void> {
    if (!this.capturing) return
    this.capturing = false
    this.audio?.stop()
    this.audio = null
    await this.drain()
    this.emit({ type: 'state', state: 'paused' })
  }

  /** Finish everything already heard, then release all resources. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.emit({ type: 'state', state: 'stopping' })
    this.capturing = false
    this.audio?.stop()
    if (this.asr) await this.drain()
    await this.dispose()
    this.emit({ type: 'state', state: 'idle' })
  }

  private async drain(): Promise<void> {
    while (this.pumping) await this.pumping
    await this.feedAsr(true)
    this.accept(await this.asr.end())
    for (let c = this.segmenter.flush(); c; c = this.segmenter.flush()) this.finishSentence(c)
    this.clearLive()
    const settled = new Promise<void>((r) => {
      this.idle.push(r)
      this.checkIdle()
    })
    await Promise.race([settled, new Promise((r) => setTimeout(r, 30_000))])
  }

  private checkIdle(): void {
    if (this.toRefine.length || this.refining || this.toTranslate.length || this.translating) return
    this.idle.splice(0).forEach((f) => f())
  }

  private async dispose(): Promise<void> {
    this.stopped = true
    this.liveAbort?.abort()
    this.mt?.stop()
    await this.wav?.close().catch(() => {})
    this.asr?.dispose()
    this.refiner?.dispose()
    this.vad?.dispose()
  }

  private get nowMs(): number {
    return this.history.endMs
  }

  // ---- audio -> tokens ----------------------------------------------------

  private onPcm(pcm: Int16Array): void {
    if (!this.capturing) return
    this.wav?.write(pcm)
    this.inbox.push(pcm)
    this.inboxSamples += pcm.length
    this.pumping ??= this.pump().finally(() => (this.pumping = null))
  }

  private async pump(): Promise<void> {
    while (this.inbox.length) {
      const pcm = this.inbox.shift()!
      this.inboxSamples -= pcm.length
      const f = new Float32Array(pcm.length)
      let sum = 0
      for (let i = 0; i < f.length; i++) {
        f[i] = pcm[i] / 32768
        sum += f[i] * f[i]
      }
      const rms = Math.sqrt(sum / Math.max(1, f.length))
      this.history.push(f)
      try {
        await this.process(f)
      } catch (e) {
        this.emit({ type: 'notice', code: 'engine-crash', detail: (e as Error).message })
        if (this.asr.active) await this.asr.end().catch(() => {})
      }
      this.report(rms)
    }
  }

  private async process(f: Float32Array): Promise<void> {
    const joined = new Float32Array(this.vadRest.length + f.length)
    joined.set(this.vadRest)
    joined.set(f, this.vadRest.length)
    const whole = joined.length - (joined.length % VAD_BLOCK)
    if (whole) await this.vad.feed(joined.subarray(0, whole))
    this.vadRest = joined.slice(whole)

    if (!this.asr.active) {
      if (!this.vad.speech) return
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
    const block = this.inboxSamples > SAMPLE_RATE ? 640 : 80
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
      this.capturing &&
      p.length > 0 &&
      p[p.length - 1].t1 - p[0].t0 >= PROBE_FROM_MS &&
      this.nowMs - this.lastProbe >= PROBE_EVERY_MS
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
    const asleep = empty && this.vad.silenceMs > SLEEP_AFTER_MS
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
      audio: this.refiner && refined === null ? this.history.slice(from, to) : null,
      refined,
      endedAt: performance.now()
    }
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
      const behind = this.toRefine.length > 3
      if (this.refiner && job.audio && job.audio.length > 4000 && !behind) {
        job.refined = await this.refiner.run(job.audio).catch(() => null)
      }
      if (job.refined !== null) {
        job.segment.src = chooseTranscript(job.segment.src, job.refined)
        this.emit({ type: 'segment', segment: { ...job.segment } })
      }
      job.audio = null
      this.toTranslate.push(job)
      this.liveAbort?.abort()
      void this.translateLoop()
    }
    this.refining = false
    this.checkIdle()
  }

  private async translateLoop(): Promise<void> {
    if (this.translating) return
    this.translating = true
    for (;;) {
      const job = this.toTranslate.shift()
      if (job) await this.translateFinal(job)
      else if (!(await this.translateLive())) break
    }
    this.translating = false
    this.checkIdle()
  }

  private get background(): string {
    let s = ''
    for (const r of [...this.recent].reverse()) {
      if (s.length + r.length > 420) break
      s = r + ' ' + s
    }
    return s.trim()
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
          background: this.background,
          terms: matchTerms(text, this.cfg.terms)
        })
      } catch (e) {
        this.emit({ type: 'notice', code: 'translator-restart', detail: (e as Error).message })
      }
    }
    if (units(text).length) this.recent = [...this.recent.slice(-3), text]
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
    if (!this.mt || !this.cfg.liveTranslation || !this.capturing) return false
    const text = stripFillers(dropOpenWord(live.src))
    const grown = units(text).length - units(live.translated).length
    if (units(text).length < 3 || grown < 2) return false
    const ac = (this.liveAbort = new AbortController())
    try {
      const out = await this.mt.translate({
        text,
        background: this.background,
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
      this.liveAbort = null
    }
  }

  // ---- reporting ----------------------------------------------------------

  private report(rms: number): void {
    const now = performance.now()
    this.peakSinceStart = Math.max(this.peakSinceStart, rms)
    if (now - this.lastLevel > 80) {
      this.lastLevel = now
      this.emit({ type: 'level', rms, speech: this.vad.speech, elapsedMs: this.cfg.startOffsetMs + this.nowMs })
    }
    if (!this.warnedSilent && this.nowMs > 12_000 && this.peakSinceStart < 0.0006) {
      this.warnedSilent = true
      this.emit({ type: 'notice', code: 'silent-input' })
    }
    if (now - this.lastStats < 1000) return
    this.lastStats = now
    const lag = (this.inboxSamples / SAMPLE_RATE) * 1000
    const sorted = [...this.latencies].sort((a, b) => a - b)
    const queue = this.toRefine.length + this.toTranslate.length
    this.emit({
      type: 'stats',
      stats: {
        asrLagMs: Math.round(lag),
        finalLatencyMs: Math.round(sorted[sorted.length >> 1] ?? 0),
        queue,
        droppedFrames: this.dropped
      }
    })
    if (!this.warnedSlow && (lag > 5000 || queue > 6)) {
      this.warnedSlow = true
      this.emit({ type: 'notice', code: 'slow-hardware' })
    }
  }
}
