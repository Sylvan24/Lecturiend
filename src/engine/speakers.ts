/**
 * Sample-prompted speaker tracking for computers that cannot run a low-latency diarizer.
 *
 * The diarization model numbers speakers in order of first appearance and is efficient only on long blocks. Every block is
 * therefore preceded by a short voice sample of each known speaker. Whoever is active during sample k is speaker k, which
 * keeps identities stable over hours, across restarts and between sessions. The block length determines the trade-off
 * between latency and computing time.
 */
import { OTHER_VOICE, SAME_VOICE, similarity } from './voiceprint'

export interface Turn {
  t0Ms: number
  t1Ms: number
  speakerId: number
}

export interface SpeakerSample {
  id: number
  pcm: Float32Array
  /** Quality of the sample: milliseconds of undisturbed speech. */
  score: number
  /** Enrolled in an earlier session: the name is applied only after independent verification. */
  enrolled?: boolean
  print?: Float32Array
}

export interface TrackerOptions {
  /** Maximum sample length per speaker. */
  sampleMs: number
  /** Undisturbed speech required before a new speaker is accepted. */
  newSpeakerMs: number
  maxSpeakers: number
  /**
   * Compares known voices again in every block. Worthwhile for long blocks; in short ones the comparison costs more
   * than the diarization model itself.
   */
  check: boolean
}

export interface TrackerHooks {
  /** A better sample of a voice is available. */
  onSample?(s: SpeakerSample): void
  /** Two numbers were identified as the same person. */
  onMerge?(from: number, into: number): void
  /** Voice comparison with an independent second model. */
  embed?: ((pcm: Float32Array) => Float32Array) | null
}

export const DEFAULT_TRACKER: TrackerOptions = { sampleMs: 8000, newSpeakerMs: 2000, maxSpeakers: 8, check: false }

const GAP_MS = 400
/** Minimum length of samples that are compared with each other. */
const UNITE_MS = 3000
/** Undisturbed speech required to overrule the diarizer for a known voice. */
const CHECK_MS = 3000
/** Shorter samples do not characterize a voice. */
const MIN_VOICE_MS = 1000
const ms = (n: number): number => n * 16

/** Sections of a speaker's turns without overlapping speech. */
export function soloParts(turns: Turn[], id: number): { t0Ms: number; t1Ms: number }[] {
  let parts = turns.filter((t) => t.speakerId === id).map((t) => ({ t0Ms: t.t0Ms, t1Ms: t.t1Ms }))
  for (const o of turns) {
    if (o.speakerId === id) continue
    parts = parts.flatMap((p) => {
      if (o.t1Ms <= p.t0Ms || o.t0Ms >= p.t1Ms) return [p]
      return [
        { t0Ms: p.t0Ms, t1Ms: o.t0Ms },
        { t0Ms: o.t1Ms, t1Ms: p.t1Ms }
      ].filter((x) => x.t1Ms > x.t0Ms)
    })
  }
  return parts
}

const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))

/** Matches the numbering of the model with known speakers, strongest evidence first. */
export function matchSpeakers(turns: Turn[], spans: { id: number; a: number; b: number }[]): Map<number, number> {
  const votes: { local: number; id: number; share: number }[] = []
  for (const s of spans) {
    const by = new Map<number, number>()
    for (const t of turns) by.set(t.speakerId, (by.get(t.speakerId) ?? 0) + overlap(t.t0Ms, t.t1Ms, s.a, s.b))
    for (const [local, n] of by) if (n > 0) votes.push({ local, id: s.id, share: n / (s.b - s.a) })
  }
  votes.sort((a, b) => b.share - a.share)
  const names = new Map<number, number>()
  const used = new Set<number>()
  for (const v of votes) {
    if (v.share < 0.25 || names.has(v.local) || used.has(v.id)) continue
    names.set(v.local, v.id)
    used.add(v.id)
  }
  return names
}

export class SpeakerTracker {
  readonly samples: SpeakerSample[] = []
  private nextId = 1
  private readonly merged = new Map<number, number>()

  constructor(
    private readonly run: (pcm: Float32Array) => Promise<Turn[]>,
    private readonly hooks: TrackerHooks = {},
    private readonly opt: TrackerOptions = DEFAULT_TRACKER
  ) {}

  /** Resolves a speaker number after merges. */
  current(id: number): number {
    let n = id
    for (let m = this.merged.get(n); m !== undefined; m = this.merged.get(n)) n = m
    return n
  }

  /** Initializes known voices, for example after a restart. */
  seed(samples: SpeakerSample[]): void {
    this.samples.push(...samples)
    this.nextId = Math.max(this.nextId, ...samples.map((s) => s.id + 1))
  }

  /**
   * @param pcm audio that ends with the new section
   * @param startMs session time of pcm[0]
   * @param freshMs session time from which results are requested
   * @returns turns in session time; id 0 is a voice that could not be identified
   */
  async track(pcm: Float32Array, startMs: number, freshMs: number): Promise<Turn[]> {
    const gap = ms(GAP_MS)
    const head = this.samples.reduce((n, s) => n + s.pcm.length + gap, 0)
    const all = new Float32Array(head + pcm.length)
    const spans: { id: number; a: number; b: number }[] = []
    let at = 0
    for (const s of this.samples) {
      all.set(s.pcm, at)
      spans.push({ id: s.id, a: at / 16, b: (at + s.pcm.length) / 16 })
      at += s.pcm.length + gap
    }
    all.set(pcm, at)
    const turns = await this.run(all)
    const names = matchSpeakers(turns, spans)
    const zero = head / 16
    const here = turns
      .filter((t) => t.t1Ms > zero)
      .map((t) => ({ t0Ms: Math.max(0, t.t0Ms - zero), t1Ms: t.t1Ms - zero, speakerId: t.speakerId }))

    for (const local of new Set(here.map((t) => t.speakerId))) {
      const solo = soloParts(here, local).sort((a, b) => b.t1Ms - b.t0Ms - (a.t1Ms - a.t0Ms))
      const total = solo.reduce((n, p) => n + p.t1Ms - p.t0Ms, 0)
      let id = names.get(local)
      const known = this.samples.find((s) => s.id === id)
      if (id === undefined || known?.enrolled || (known && this.mistaken(known, pcm, solo, total))) {
        names.delete(local)
        if (total < this.opt.newSpeakerMs) continue
        const voice = cutSample(pcm, solo, this.opt.sampleMs)
        // Only fragments between the words of other speakers, which are insufficient for a decision.
        if (voice.length < ms(MIN_VOICE_MS)) continue
        id = (await this.identify(voice, known)) ?? undefined
        if (id === undefined) {
          if (this.samples.length >= this.opt.maxSpeakers) continue
          id = this.nextId++
        }
        names.set(local, id)
      }
      this.learn(id, pcm, solo)
    }
    return here
      .map((t) => ({ t0Ms: t.t0Ms + startMs, t1Ms: t.t1Ms + startMs, speakerId: this.current(names.get(t.speakerId) ?? 0) }))
      .filter((t) => t.t1Ms > freshMs)
      .map((t) => ({ ...t, t0Ms: Math.max(t.t0Ms, freshMs) }))
      .sort((a, b) => a.t0Ms - b.t0Ms)
  }

  /**
   * The diarizer mistakes a new speaker for a known one if that person is silent for the rest of the block. With
   * sufficient undisturbed speech, the second model can overrule it.
   */
  private mistaken(known: SpeakerSample, pcm: Float32Array, solo: { t0Ms: number; t1Ms: number }[], total: number): boolean {
    const { embed } = this.hooks
    if (!embed || !this.opt.check || total < CHECK_MS || known.score < UNITE_MS) return false
    const voice = cutSample(pcm, solo, CHECK_MS)
    if (voice.length < ms(MIN_VOICE_MS)) return false
    return similarity(embed(voice), (known.print ??= embed(known.pcm))) < OTHER_VOICE
  }

  /**
   * Identifies a voice among the known ones. `claimed` is the enrolled person proposed by the diarizer. An enrolled
   * name requires agreement of both models.
   */
  private async identify(voice: Float32Array, claimed: SpeakerSample | undefined): Promise<number | null> {
    const { embed } = this.hooks
    if (!embed) {
      const id = await this.recognize(voice)
      const known = this.samples.find((s) => s.id === id)
      if (known?.enrolled && known !== claimed) return null
      if (known) known.enrolled = false
      return id
    }
    const print = embed(voice)
    const scored = this.samples
      .map((s) => ({ s, like: similarity(print, (s.print ??= embed(s.pcm))) }))
      .sort((a, b) => b.like - a.like)
    const [best] = scored
    if (best && best.like >= SAME_VOICE) {
      best.s.enrolled = false
      return best.s.id
    }
    const id = await this.recognize(voice)
    const match = scored.find((x) => x.s.id === id)
    return match && !match.s.enrolled && match.like > OTHER_VOICE ? id : null
  }

  /**
   * Verifies a voice that appears to be new. The model first heard it after the samples; here the order is reversed.
   * Without this step, one person was often split into several.
   */
  private async recognize(voice: Float32Array): Promise<number | null> {
    if (!this.samples.length) return null
    const gap = ms(GAP_MS)
    const all = new Float32Array(voice.length + this.samples.reduce((n, s) => n + gap + s.pcm.length, 0))
    all.set(voice)
    let at = voice.length
    const spans = this.samples.map((s) => {
      at += gap
      all.set(s.pcm, at)
      const span = { id: s.id, a: at / 16, b: (at + s.pcm.length) / 16 }
      at += s.pcm.length
      return span
    })
    const turns = await this.run(all)
    const share = (local: number, a: number, b: number): number =>
      turns.filter((t) => t.speakerId === local).reduce((n, t) => n + overlap(t.t0Ms, t.t1Ms, a, b), 0) / (b - a)
    const locals = [...new Set(turns.map((t) => t.speakerId))]
    const own = locals.sort((x, y) => share(y, 0, voice.length / 16) - share(x, 0, voice.length / 16))[0]
    if (own === undefined) return null
    const best = spans.map((s) => ({ id: s.id, share: share(own, s.a, s.b) })).sort((a, b) => b.share - a.share)[0]
    return best.share >= 0.5 ? best.id : null
  }

  /** An initial sample may be too short to identify a person, so the comparison is repeated whenever the sample improves. */
  private unite(s: SpeakerSample): boolean {
    const { embed } = this.hooks
    if (!embed || s.score < UNITE_MS) return false
    s.print = embed(s.pcm)
    const [best] = this.samples
      .filter((o) => o !== s && o.score >= UNITE_MS)
      .map((o) => ({ o, like: similarity(s.print!, (o.print ??= embed(o.pcm))) }))
      .sort((a, b) => b.like - a.like)
    if (!best || best.like < SAME_VOICE) return false
    const [from, into] = best.o.enrolled || best.o.id < s.id ? [s, best.o] : [best.o, s]
    into.enrolled = false
    this.samples.splice(this.samples.indexOf(from), 1)
    this.merged.set(from.id, into.id)
    this.hooks.onMerge?.(from.id, into.id)
    return true
  }

  /** Keeps the longest undisturbed speech of every speaker as the sample. */
  private learn(id: number, pcm: Float32Array, solo: { t0Ms: number; t1Ms: number }[]): void {
    const known = this.samples.find((s) => s.id === id)
    if (known && known.score >= this.opt.sampleMs) return
    const sample = cutSample(pcm, solo, this.opt.sampleMs)
    const score = sample.length / 16
    if (score < MIN_VOICE_MS || score <= (known?.score ?? 0)) return
    const next = { id, pcm: sample, score }
    if (known) this.samples[this.samples.indexOf(known)] = next
    else this.samples.push(next)
    if (!this.unite(next)) this.hooks.onSample?.(next)
  }
}

/** Joins the longest sections up to the requested length. */
export function cutSample(pcm: Float32Array, solo: { t0Ms: number; t1Ms: number }[], wantedMs: number): Float32Array {
  const out = new Float32Array(ms(wantedMs))
  let at = 0
  for (const p of solo) {
    const from = Math.round(ms(p.t0Ms))
    const piece = pcm.subarray(from, Math.min(Math.round(ms(p.t1Ms)), from + out.length - at))
    if (piece.length < ms(500)) break
    out.set(piece, at)
    at += piece.length
  }
  return out.slice(0, at)
}
