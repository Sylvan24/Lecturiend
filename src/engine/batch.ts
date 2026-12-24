import type { Segment } from '../shared/types'
import { alignWords, toSentences, type Sentence } from './captions'
import { Engine } from './engine'
import { Refiner, StreamRecognizer, Vad } from './recognizer'
import { toFloat } from './recording'
import { restoreTerms, units } from './text'
import type { BackendInfo } from 'transcribe-cpp'
import type { EngineStart } from '../shared/types'

const VAD_BLOCK = 512
/** The recogniser was trained on pieces of up to half a minute; more context means fewer mistakes. */
const MAX_PIECE_MS = 28_000
const MIN_PIECE_MS = 10_000
/** A pause this long is a safe place to cut once the piece is long enough. */
const PAUSE_MS = 700
/** Silence this long ends a piece of any length and is not recognised at all. */
const LONG_PAUSE_MS = 3000
/** Sound kept in front of and behind speech. */
const MARGIN_MS = 300

interface Pause {
  at: number
  length: number
}

/**
 * Transcribes a complete recording. Nobody waits for the next word, so instead
 * of a streaming model followed by corrections, one accurate model hears each
 * piece once, with context on both sides. A sentence that a cut went through is
 * heard again as a whole at the start of the next piece.
 *
 * Translation, speakers, progress and restarts are those of the live engine.
 */
export class BatchEngine extends Engine {
  private witness: StreamRecognizer | null = null
  private recognisedMs = 0

  protected override async loadModels(cfg: EngineStart, gpu: BackendInfo | null, threads: number): Promise<void> {
    await this.loadTranslator(cfg, gpu, threads)
    const jobs: Promise<unknown>[] = [
      Vad.load(cfg.models.vad).then((v) => (this.vad = v)),
      Refiner.load(cfg.models.refine!, gpu, cfg.srcLang, threads).then((r) => (this.refiner = r))
    ]
    // The accurate model takes no glossary, so with terms the streaming model listens as well.
    if (cfg.terms.length) jobs.push(StreamRecognizer.load(cfg.models.stream, gpu, cfg.srcLang, threads).then((a) => (this.witness = this.asr = a)))
    if (this.mt && !cfg.translateLater) jobs.push(this.mt.start())
    const bad = (await Promise.allSettled(jobs)).find((r) => r.status === 'rejected')
    if (bad) throw (bad as PromiseRejectedResult).reason
  }

  /** The words of an unfinished caption are final already. */
  protected override resumeCaption(segment: Segment): void {
    this.toTranslate.push({ segment, refineFrom: null, refined: null, sure: 1, endedAt: performance.now() })
    void this.translateLoop()
  }

  protected override async follow(): Promise<void> {
    let start = -1
    let pauses: Pause[] = []
    let rest = new Float32Array(0)
    let heard = this.reader.posMs
    this.recognisedMs = heard
    while (!this.stopped) {
      const pcm = await this.reader.next(512)
      const end = pcm.length === 0
      if (!end) {
        const f = toFloat(pcm)
        const all = new Float32Array(rest.length + f.length)
        all.set(rest)
        all.set(f, rest.length)
        for (let i = 0; i + VAD_BLOCK <= all.length; i += VAD_BLOCK) {
          await this.vad.feed(all.subarray(i, i + VAD_BLOCK))
          heard += VAD_BLOCK / 16
          if (this.vad.near) {
            if (start < 0) start = Math.max(this.recognisedMs, heard - 64 - MARGIN_MS)
            this.speechAt.push(heard)
          } else if (start >= 0) {
            const quiet = this.vad.silenceMs
            const last = pauses[pauses.length - 1]
            if (last && last.at >= heard - quiet - 200) Object.assign(last, { at: heard, length: quiet })
            else if (quiet >= 160) pauses.push({ at: heard, length: quiet })
          }
          const length = heard - start
          if (start < 0 || (length < MAX_PIECE_MS && !(length >= MIN_PIECE_MS && this.vad.silenceMs >= PAUSE_MS) && this.vad.silenceMs < LONG_PAUSE_MS)) continue
          const cut = this.cutPoint(start, heard, pauses)
          const next = await this.hear(start, cut.at, cut.safe)
          pauses = pauses.filter((p) => p.at - p.length > next)
          start = !this.vad.near && next >= heard - this.vad.silenceMs ? -1 : next
        }
        rest = all.slice(all.length - (all.length % VAD_BLOCK))
      } else {
        if (!this.finishing) {
          await new Promise((r) => setTimeout(r, 50))
          continue
        }
        if (start >= 0) await this.hear(start, this.reader.posMs, true)
        this.recognisedMs = this.reader.posMs
        break
      }
      if (start < 0) this.recognisedMs = Math.max(this.recognisedMs, heard - this.vad.silenceMs)
      this.lagMs = (await this.reader.endMs()) - this.reader.posMs
      this.report()
    }
    if (this.stopped) return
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

  /** Recognise one piece. Returns where the next one starts. */
  private async hear(from: number, to: number, safe: boolean): Promise<number> {
    const pcm = await this.reader.slice(from, to)
    if (pcm.length < 1600) return to
    const { text, words } = await this.refiner!.runTimed(pcm)
    let sentences = toSentences(alignWords(text, words, from))
    const last = sentences[sentences.length - 1]
    let next = to
    if (!safe && last && !last.closed && sentences.length > 1 && last.t0 - from > (to - from) * 0.4) {
      sentences = sentences.slice(0, -1)
      next = Math.max(sentences[sentences.length - 1].t1, last.t0 - 120)
    }
    if (this.witness && this.vocabulary.length && sentences.length) await this.checkTerms(pcm, from, sentences)
    for (const s of sentences) this.addCaption(s)
    this.recognisedMs = next
    this.report()
    return next
  }

  private async checkTerms(pcm: Float32Array, from: number, sentences: Sentence[]): Promise<void> {
    const tokens = await this.witness!.whole(pcm, from)
    for (const s of sentences) {
      // Token times are a little late, see TOKEN_DELAY_MS.
      const said = tokens.filter((t) => t.t0 >= s.t0 - 100 && t.t0 <= s.t1 + 700).map((t) => t.text).join('')
      s.text = restoreTerms(said, s.text, this.vocabulary)
    }
  }

  private addCaption(s: Sentence): void {
    if (!units(s.text).length) return
    const segment: Segment = { id: this.nextId++, t0: Math.round(s.t0), t1: Math.round(s.t1), src: s.text, tgt: '', done: false }
    this.emit({ type: 'segment', segment: { ...segment } })
    if (this.cfg.models.diar) this.unlabelled.push(segment)
    this.toTranslate.push({ segment, refineFrom: null, refined: null, sure: 1, endedAt: performance.now() })
    void this.translateLoop()
  }

  protected override get safeMs(): number {
    return this.recognisedMs
  }
}
