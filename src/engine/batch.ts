import type { Segment } from '../shared/types'
import { alignWords, joinWords, retime, toSentences, type Sentence, type TimedWord } from './captions'
import { Engine } from './engine'
import { findGpu, Refiner, StreamRecognizer, Vad } from './recognizer'
import { toFloat } from './recording'
import { chooseTranscript, restoreTerms, units } from './text'
import type { BackendInfo } from 'transcribe-cpp'
import type { EngineEvent, EngineStart } from '../shared/types'
import type { Translator, Turn } from './translator'

const VAD_BLOCK = 512
/** Maximum segment length. The recognizer was trained on segments of up to 30 s, and longer context reduces errors. */
const MAX_PIECE_MS = 28_000
const MIN_PIECE_MS = 10_000
/** A pause of this length is a safe cut once the segment is long enough. */
const PAUSE_MS = 700
/** Silence of this length ends a segment of any length and is not recognized. */
const LONG_PAUSE_MS = 3000
/** Audio kept before and after speech. */
const MARGIN_MS = 300

/** If no pause allows a clean cut, the next segment starts this much earlier, at the longest pause within the range. */
const OVERLAP_MIN_MS = 2500
const OVERLAP_MS = 5000
const OVERLAP_MAX_MS = 8000
/** Audio skipped where the model repeatedly produces no words, which happens in noise and music. */
const SKIP_MS = 4000
/** Segments recognized per batch. On a GPU, decoding four segments takes little longer than decoding one. */
const TOGETHER_GPU = 4
const TOGETHER_CPU = 2

/**
 * On a GPU, several conversations are translated in parallel, each covering a run of consecutive sentences. Every
 * conversation keeps its own preceding sentences as context, so only the first sentence of a run lacks its
 * predecessor.
 */
const LANES = 4
const RUN = 12

/** Models that remain loaded between files, which saves 5 to 12 s per file. */
export interface Kept {
  key: string
  refiner: Refiner
  wording: Refiner | null
  witness: StreamRecognizer | null
  mt: Translator | null
}

const keyOf = ({ models, devices, srcLang, tgtLang }: EngineStart): string =>
  JSON.stringify([models.refine, models.wording, models.stream, models.mt, devices, srcLang, tgtLang])

function drop(k: Kept): void {
  k.mt?.stop()
  for (const m of [k.refiner, k.wording, k.witness]) m?.dispose()
}

interface Piece {
  from: number
  to: number
  /** Cut in an actual pause, so no word can occur on both sides. */
  safe: boolean
}

interface Heard {
  text: string
  words: { text: string; t0Ms: number; t1Ms: number }[]
}

interface Pause {
  at: number
  length: number
}

/**
 * Transcribes a complete recording.
 *
 * Latency is irrelevant for files, so the streaming model with subsequent refinement is replaced by the accurate model,
 * which processes long segments in batches. Segments overlap where the speaker did not pause. Translation, speaker
 * tracking, progress reporting and recovery are shared with the live engine.
 */
export class BatchEngine extends Engine {
  private witness: StreamRecognizer | null = null
  /** Set shortly before completion. Until then, stopping indicates a failure. */
  private keeping = false
  /** Model with better text accuracy than `refiner` but without word timestamps. */
  private wording: Refiner | null = null
  private recognizedMs = 0
  private lanes: { talk: (Turn & { id: number })[]; busy: boolean }[] = []
  /** No further sentences will be added. */
  private heardAll = false
  private pieces: Piece[] = []
  private hearing: Promise<void> = Promise.resolve()
  private busy = false
  /** End of the last segment, already recognized but not yet emitted because the overlapping segment may correct it. */
  private open: TimedWord[] = []
  /** Set on completion if the models can serve another file. */
  kept: Kept | null = null

  constructor(emit: (e: EngineEvent) => void, private inherited: Kept | null = null) {
    super(emit)
  }

  protected override async loadModels(cfg: EngineStart, gpu: BackendInfo | null): Promise<void> {
    const lanes = (await findGpu(cfg.devices.mt)) ? LANES : 1
    this.lanes = Array.from({ length: lanes }, () => ({ talk: [], busy: false }))
    const old = this.inherited
    this.inherited = null
    if (old && old.key === keyOf(cfg) && !cfg.translateLater) return this.adopt(old, cfg, gpu)
    if (old) drop(old)
    await this.loadTranslator(cfg, lanes)
    const jobs: Promise<unknown>[] = [
      Vad.load(cfg.models.vad).then((v) => (this.vad = v)),
      this.loadRefiner(cfg).then(async () => {
        // The published speech library does not accept a glossary for this model. In that case the streaming model
        // runs as well and provides the evidence for terms.
        if (cfg.terms.some((t) => !t.quiet) && !this.refiner!.takesTerms) await StreamRecognizer.load(cfg.models.stream, gpu, cfg.srcLang, cfg.threads.refine).then((a) => (this.witness = this.asr = a))
      })
    ]
    if (cfg.models.wording) jobs.push(findGpu(cfg.devices.refine).then(async (g) => (this.wording = await Refiner.load(cfg.models.wording!, g, cfg.srcLang, cfg.threads.refine))))
    if (this.mt && !cfg.translateLater) jobs.push(this.mt.start())
    const bad = (await Promise.allSettled(jobs)).find((r) => r.status === 'rejected')
    if (bad) throw (bad as PromiseRejectedResult).reason
  }

  private async adopt(old: Kept, cfg: EngineStart, gpu: BackendInfo | null): Promise<void> {
    this.refineOnGpu = (await findGpu(cfg.devices.refine)) !== null
    this.mt = old.mt
    this.translatorCard = (await findGpu(cfg.devices.mt))?.description ?? null
    this.refiner = old.refiner
    this.wording = old.wording
    this.witness = old.witness
    this.refiner.renew()
    this.wording?.renew()
    if (this.witness) this.asr = this.witness
    else if (cfg.terms.some((t) => !t.quiet) && !this.refiner.takesTerms) this.witness = this.asr = await StreamRecognizer.load(cfg.models.stream, gpu, cfg.srcLang, cfg.threads.refine)
    this.vad = await Vad.load(cfg.models.vad)
  }

  override finish(): Promise<void> {
    this.keeping = true
    return super.finish()
  }

  /** Words of an unfinished caption are already final. */
  protected override resumeCaption(segment: Segment): void {
    this.toTranslate.push({ stream: segment.src, segment, refineFrom: null, from: 0, settled: true, refined: null, sure: 1, endedAt: performance.now() })
    void this.translateLoop()
  }

  protected override async follow(): Promise<void> {
    let start = -1
    let pauses: Pause[] = []
    let rest = new Float32Array(0)
    let heard = this.reader.posMs
    this.recognizedMs = heard
    let planned = heard
    while (!this.stopped) {
      const pcm = await this.reader.next(512)
      this.lagMs = (await this.reader.endMs()) - this.reader.posMs
      const end = pcm.length === 0
      if (!end) {
        const f = toFloat(pcm)
        const all = new Float32Array(rest.length + f.length)
        all.set(rest)
        all.set(f, rest.length)
        const whole = all.length - (all.length % VAD_BLOCK)
        for (const p of whole ? await this.vad.scan(all.subarray(0, whole)) : []) {
          this.vad.update(p)
          heard += VAD_BLOCK / 16
          if (this.vad.near) {
            if (start < 0) start = Math.max(planned, heard - 64 - MARGIN_MS)
            if (this.cfg.models.diar) this.speechAt.push(heard)
          } else if (start >= 0) {
            const quiet = this.vad.silenceMs
            const last = pauses[pauses.length - 1]
            if (last && last.at >= heard - quiet - 200) Object.assign(last, { at: heard, length: quiet })
            else if (quiet >= 160) pauses.push({ at: heard, length: quiet })
          }
          const length = heard - start
          if (start < 0 || (length < MAX_PIECE_MS && !(length >= MIN_PIECE_MS && this.vad.silenceMs >= PAUSE_MS) && this.vad.silenceMs < LONG_PAUSE_MS)) continue
          const cut = this.cutPoint(start, heard, pauses)
          await this.plan({ from: start, to: cut.at, safe: cut.safe })
          planned = cut.at
          const next = cut.safe ? cut.at : this.overlapFrom(cut.at, pauses)
          pauses = pauses.filter((p) => p.at - p.length > next)
          start = cut.safe && !this.vad.near && next >= heard - this.vad.silenceMs ? -1 : next
        }
        rest = all.slice(whole)
      } else {
        if (!this.finishing) {
          await new Promise((r) => setTimeout(r, 50))
          continue
        }
        if (start >= 0) this.pieces.push({ from: start, to: this.reader.posMs, safe: true })
        await this.recognize()
        await this.hearing
        this.recognizedMs = this.reader.posMs
        break
      }
      if (start < 0 && !this.pieces.length && !this.busy) this.recognizedMs = Math.max(this.recognizedMs, heard - this.vad.silenceMs)
      this.report()
    }
    if (this.stopped) return
    this.heardAll = true
    void this.translateLoop()
    if (this.tracking) await new Promise<void>((r) => (this.speakersFlushed = r))
    if (this.cfg.translateLater) await this.startTranslating()
    await this.untilIdle()
  }

  private cutPoint(start: number, heard: number, pauses: Pause[]): { at: number; safe: boolean } {
    const quiet = this.vad.silenceMs
    if (quiet >= PAUSE_MS) return { at: heard - quiet + Math.min(quiet / 2, MARGIN_MS), safe: true }
    const usable = pauses.filter((p) => p.at - start >= MIN_PIECE_MS)
    const best = usable.reduce<Pause | null>((a, b) => (a && a.length > b.length ? a : b), null)
    return best ? { at: best.at - best.length / 2, safe: best.length >= PAUSE_MS } : { at: heard, safe: false }
  }

  /** Start of a segment that repeats the end of the previous one, which was cut at `to`. */
  private overlapFrom(to: number, pauses: Pause[]): number {
    const usable = pauses.filter((p) => p.at <= to - OVERLAP_MIN_MS && p.at - p.length >= to - OVERLAP_MAX_MS)
    const best = usable.reduce<Pause | null>((a, b) => (a && a.length > b.length ? a : b), null)
    return best ? best.at - best.length / 2 : to - OVERLAP_MS
  }

  private async plan(piece: Piece): Promise<void> {
    this.pieces.push(piece)
    if (this.pieces.length >= (this.refineOnGpu ? TOGETHER_GPU : TOGETHER_CPU)) await this.recognize()
  }

  /** Recognition runs concurrently with segmentation, one batch at a time. */
  private async recognize(): Promise<void> {
    await this.hearing
    if (this.stopped) return
    this.busy = true
    this.hearing = this.hear(this.pieces.splice(0)).finally(() => (this.busy = false))
    // The error is rethrown to the next awaiting caller; this handler only prevents an unhandled rejection.
    this.hearing.catch(() => {})
  }

  private async hear(planned: Piece[]): Promise<void> {
    const pieces: (Piece & { pcm: Float32Array })[] = []
    for (const p of planned) {
      const pcm = await this.reader.slice(p.from, p.to)
      if (pcm.length >= 1600) pieces.push({ ...p, pcm })
    }
    if (!pieces.length) return
    const heard = await this.refiner!.runTimed(pieces.map((p) => p.pcm))
    for (const [i, h] of heard.entries()) if (h.partial) heard[i] = await this.hearRest(h, pieces[i].pcm)
    const better = this.wording ? await this.wording.runMany(pieces.map((p) => p.pcm)) : []
    for (const [i, { from, to, safe, pcm }] of pieces.entries()) {
      const { text, words } = better[i] ? this.reword(heard[i], better[i]) : heard[i]
      const sentences = toSentences(joinWords(this.open, alignWords(text, words, from)))
      // The next segment also covers the last sentence and everything after it.
      this.open = safe ? [] : (sentences.pop()?.words ?? [])
      if (this.witness && this.vocabulary.length && sentences.length) await this.checkTerms(pcm, from, sentences)
      for (const s of sentences) this.addCaption(s)
      this.recognizedMs = this.open.length ? this.open[0].t0 - 120 : to
    }
    this.report()
  }

  /**
   * Continues a segment in which the model stopped early. Failing instead would end the transcription of the whole file,
   * because every further engine would stop at the same position.
   */
  private async hearRest(h: Heard & { partial?: boolean }, pcm: Float32Array): Promise<Heard> {
    let { text, words, partial } = h
    let from = 0
    while (partial && !this.stopped) {
      const end = words[words.length - 1]?.t1Ms ?? 0
      from = end > from ? end : from + SKIP_MS
      const rest = pcm.subarray(Math.round(from * 16))
      if (rest.length < 16_000) break
      const [next] = await this.refiner!.runTimed([rest])
      const at = from
      words = [...words, ...next.words.map((w) => ({ ...w, t0Ms: w.t0Ms + at, t1Ms: w.t1Ms + at }))]
      text = [text, next.text].filter(Boolean).join(/[\u3400-\u9fff]/.test(next.text) ? '' : ' ')
      partial = next.partial
      this.report()
    }
    return { text, words }
  }

  /** The first model remains the reference for timestamps and terms and guards against hallucinated text. */
  private reword(heard: Heard, second: string): Heard {
    const better = chooseTranscript(heard.text, second)
    if (better === heard.text) return heard
    const text = this.refiner!.takesTerms ? restoreTerms(heard.text, better, this.vocabulary) : better
    return { text, words: retime(text, heard.words) }
  }

  override async dispose(): Promise<void> {
    // Models unloaded to free memory for the translator cannot be reused, so the next file starts with a new engine.
    if (this.keeping && !this.stopped && this.refiner && (this.mt ? !this.mt.failed : this.cfg.srcLang === this.cfg.tgtLang)) {
      this.kept = { key: keyOf(this.cfg), refiner: this.refiner, wording: this.wording, witness: this.witness, mt: this.mt }
      this.mt = this.refiner = this.wording = this.witness = null
      this.asr = undefined!
    }
    await super.dispose()
    this.wording?.dispose()
  }

  private async checkTerms(pcm: Float32Array, from: number, sentences: Sentence[]): Promise<void> {
    const tokens = await this.witness!.whole(pcm, from)
    for (const s of sentences) {
      // Token timestamps lag behind the audio, see TOKEN_DELAY_MS.
      const said = tokens.filter((t) => t.t0 >= s.t0 - 100 && t.t0 <= s.t1 + 700).map((t) => t.text).join('')
      s.text = restoreTerms(said, s.text, this.vocabulary)
    }
  }

  private addCaption(s: Sentence): void {
    if (!units(s.text).length) return
    const segment: Segment = { id: this.nextId++, t0: Math.round(s.t0), t1: Math.round(s.t1), src: s.text, tgt: '', done: false }
    this.emit({ type: 'segment', segment: { ...segment } })
    if (this.cfg.models.diar) {
      this.unlabelled.push(segment)
      this.captions.push(segment)
    }
    this.toTranslate.push({ stream: segment.src, segment, refineFrom: null, from: 0, settled: true, refined: null, sure: 1, endedAt: performance.now() })
    void this.translateLoop()
  }

  protected override async translateLoop(): Promise<void> {
    if (this.cfg.translateLater) return
    await Promise.all(this.lanes.map((_, i) => this.translateRuns(i)))
  }

  private async translateRuns(lane: number): Promise<void> {
    const l = this.lanes[lane]
    if (l.busy) return
    l.busy = this.translating = true
    // One lane is always active. Another one starts only when a full run of sentences is available for it.
    const enough = (): boolean => this.toTranslate.length >= (this.heardAll || lane === 0 ? 1 : RUN)
    while (!this.stopped && enough()) {
      for (const job of this.toTranslate.splice(0, RUN)) await this.translateFinal(job, lane, l.talk)
    }
    l.busy = false
    this.translating = this.lanes.some((x) => x.busy)
    this.checkIdle()
  }

  protected override get safeMs(): number {
    return this.recognizedMs
  }
}
