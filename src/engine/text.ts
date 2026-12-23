import type { GlossaryTerm } from '../shared/types'

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/

/** Comparable units: lower-cased words, or single characters for CJK. */
export function units(s: string): string[] {
  const out: string[] = []
  for (const w of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (CJK.test(w)) out.push(...w)
    else out.push(w)
  }
  return out
}

/** Edit distance over units, normalised by the longer input. 0 = same, 1 = unrelated. */
export function distance(a: string, b: string): number {
  const x = units(a)
  const y = units(b)
  if (!x.length && !y.length) return 0
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const cur = [i]
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[y.length] / Math.max(x.length, y.length)
}

/** True when a decoder got stuck repeating itself. */
export function isLooping(s: string): boolean {
  const u = units(s)
  for (let n = 1; n <= 8; n++) {
    let run = 1
    for (let i = n; i + n <= u.length; i += n) {
      const same = u.slice(i, i + n).every((w, k) => w === u[i - n + k])
      run = same ? run + 1 : 1
      if (run >= (n === 1 ? 6 : 4)) return true
    }
  }
  return false
}

/**
 * Choose between the streaming text and the refined text. The refiner is more
 * accurate but is a language model, so on odd audio it can invent, repeat or
 * drop content; the streaming text then acts as the witness.
 */
export function chooseTranscript(stream: string, refined: string): string {
  const r = refined.trim()
  if (!r) return stream
  if (isLooping(r) && !isLooping(stream)) return stream
  const ns = units(stream).length
  const nr = units(r).length
  if (ns >= 4 && (nr < ns * 0.5 || nr > ns * 1.8 + 3)) return stream
  if (ns >= 6 && distance(stream, r) > 0.65) return stream
  return repairEdges(stream, r)
}

const FILLER = /(^|[\s,])(?:uh|um|uhm|erm|ah|eh|hmm|mm)(?=[\s,.?!]|$)[,]?/gi

/** Drop hesitation sounds before translation; the transcript keeps them. */
export function stripFillers(s: string): string {
  const out = s.replace(FILLER, '$1').replace(/\s+/g, ' ').replace(/\s+([,.?!])/g, '$1').replace(/^[\s,]+/, '').trim()
  return out
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Glossary entries that occur in the text, longest first, overlaps removed. */
export function matchTerms(text: string, terms: GlossaryTerm[], limit = 12): GlossaryTerm[] {
  const hits: GlossaryTerm[] = []
  let rest = text
  for (const t of [...terms].sort((a, b) => b.src.length - a.src.length)) {
    if (!t.tgt || !t.src) continue
    const re = CJK.test(t.src)
      ? new RegExp(escape(t.src), 'gu')
      : new RegExp(`(?<![\\p{L}\\p{N}])${escape(t.src)}(?:s|es)?(?![\\p{L}\\p{N}])`, /^[A-Z0-9]{2,5}$/.test(t.src) ? 'gu' : 'giu')
    if (!re.test(rest)) continue
    hits.push(t)
    rest = rest.replace(re, ' ')
    if (hits.length >= limit) break
  }
  return hits
}

export function commonPrefix(a: string, b: string): string {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  // Never split a surrogate pair.
  if (i > 0 && /[\ud800-\udbff]/.test(a[i - 1])) i--
  return a.slice(0, i)
}

/** The recogniser emits word pieces, so the last word of live text may be cut short. */
export function dropOpenWord(s: string): string {
  if (/[^\p{L}\p{N}]$/u.test(s) || CJK.test(s.slice(-1))) return s
  return s.replace(/\s*\S+$/u, '')
}

/** Hide the least reliable end of a live translation; it is what changes most. */
export function maskTail(s: string): string {
  if (CJK.test(s)) return s.slice(0, Math.min(Math.floor(s.length / 2), s.length - 3 > 0 ? s.length - 3 : 0))
  const words = s.match(/\s*\S+/gu) ?? []
  return words.slice(0, Math.floor(words.length / 2)).join('')
}

/**
 * Cutting audio between two run-together words can clip a short first or last
 * word ("the", "all"). The streaming text heard it, so put it back.
 */
export function repairEdges(stream: string, refined: string): string {
  const s = units(stream)
  const r = units(refined)
  if (r.length < 3 || s.length < 4 || CJK.test(stream)) return refined
  let out = refined
  const raw = stream.split(/\s+/)
  if (s[1] === r[0] && s[2] === r[1] && s[0] !== r[0] && units(raw[0]).length === 1) {
    const keepCase = /^\S*[A-Z]\S*[A-Z]|^I\b/.test(out) || /^[A-Z]/.test(raw[1] ?? '')
    const rest = keepCase ? out : out[0].toLowerCase() + out.slice(1)
    out = raw[0][0].toUpperCase() + raw[0].slice(1) + ' ' + rest
  }
  const n = s.length
  const m = r.length
  if (s[n - 2] === r[m - 1] && s[n - 3] === r[m - 2] && s[n - 1] !== r[m - 1]) {
    const end = out.match(/[.?!]+$/)?.[0] ?? ''
    out = out.slice(0, out.length - end.length) + ' ' + raw[raw.length - 1].replace(/[^\p{L}\p{N}]+$/u, '') + end
  }
  return out
}
