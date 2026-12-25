import { COMMON_WORDS } from '../shared/common-words'
import type { TermPack } from '../shared/packs'
import type { GlossaryTerm } from '../shared/types'

const PACK_MAX = 20_000
const HAN = /[\u3400-\u9fff]/

/** Fields of comma-separated values, including quoted fields with line breaks. */
export function* csvRows(text: string): Generator<string[]> {
  let row: string[] = []
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  while (i < text.length) {
    let field = ''
    if (text[i] === '"') {
      for (i++; i < text.length; i++) {
        if (text[i] !== '"') field += text[i]
        else if (text[i + 1] === '"') field += text[i++]
        else break
      }
      i++
    }
    const from = i
    while (i < text.length && text[i] !== ',' && text[i] !== '\n') i++
    field += text.slice(from, i)
    row.push(field.trim())
    if (text[i] !== ',') {
      yield row
      row = []
    }
    i++
  }
  if (row.length) yield row
}

const everyday = (w: string): boolean => COMMON_WORDS.has(w) || COMMON_WORDS.has(w.replace(/s$/, '')) || COMMON_WORDS.has(w.replace(/es$/, ''))

/** English names of an entry: "Inheritance; heredity", "thin layer chromatography {= TLC}". */
function names(s: string): string[] {
  return s
    .replace(/[{(（[［【][^})）\]］】]*[})）\]］】]/g, ' ')
    .split(/[;；/]/)
    .map((x) => x.replace(/[\s\u00a0\u3000]+/g, ' ').trim())
    // A comma may separate synonyms or invert a name ("acid, strong"), which cannot be distinguished.
    .filter((x) => /^[\p{Script=Latin}\d][\p{Script=Latin}\p{Script=Greek}\d .'’+-]*$/u.test(x) && x.length > 2 && x.length <= 60)
    .filter((x) => !everyday(x.toLowerCase()) && !/^\d+$/.test(x))
}

/** Preferred Chinese name: annotations are removed, optional characters are kept, and only the first synonym is used. */
export function chineseName(s: string): string {
  const first = s
    .replace(/[\s\u00a0\u3000]+/g, ' ')
    .replace(/【[^】]*】|〔[^〕]*〕|〈[^〉]*〉|\{[^}]*\}|[(（][^)）]*[)）]|[﹡*]/g, '')
    .replace(/[[［]的[\]］]/g, '')
    .replace(/[[\]［］]/g, '')
    .split(/[;；,，、/|]/)
    .map((x) => x.trim())
    .find(Boolean) ?? ''
  return HAN.test(first) && first.length <= 24 ? first : ''
}

/**
 * A single word may have a general meaning that is more frequent in a lecture ("emigration"). It is accepted if the
 * dictionary lists only technical meanings, or if the general meaning has two characters in common.
 */
function agrees(tgt: string, all: string): boolean {
  if (tgt.length < 2) return false
  const general = all.split('\\n').filter((l) => !l.trim().startsWith('[')).join(' ')
  return !general || Array.from({ length: tgt.length - 1 }, (_, i) => tgt.slice(i, i + 2)).some((x) => general.includes(x))
}

function* entries(pack: TermPack, text: string): Generator<{ en: string; zh: string; rank: number }> {
  if (pack.format === 'ai') {
    for (const line of text.split('\n')) {
      const [id, en, zh] = line.split('|')
      if (/^AITD-/.test(id) && zh) yield { en, zh, rank: 0 }
    }
    return
  }
  const rows = csvRows(text)
  const head = (rows.next().value as string[] | undefined) ?? []
  const at = (name: string): number => head.findIndex((h) => h.includes(name))
  if (pack.format === 'naer') {
    const [en, zh] = [at('英文名稱'), at('中國大陸譯名')]
    if (en < 0 || zh < 0) return
    for (const r of rows) if (r[zh] && r[en]) yield { en: r[en], zh: r[zh], rank: 0 }
    return
  }
  const [en, zh, bnc, frq] = ['word', 'translation', 'bnc', 'frq'].map((h) => head.indexOf(h))
  if (en < 0 || zh < 0) return
  const mark = `[${pack.label}]`
  for (const r of rows) {
    const line = r[zh]?.includes(mark) ? r[zh].split('\\n').find((l) => l.trim().startsWith(mark)) : undefined
    // Entries without a frequency are listed after all others, shorter ones first.
    if (!line || /^(?:in|on|at|by|to|of|for|as|the|a|an|be|have)\s|\b(?:sb|sth|one's)\b|\s(?:of|for|to|in|on|with|by|at)$/.test(r[en])) continue
    const tgt = line.trim().slice(mark.length)
    if (!r[en].includes(' ') && !agrees(chineseName(tgt), r[zh])) continue
    yield { en: r[en], zh: tgt, rank: Number(r[frq]) || Number(r[bnc]) || 1e6 + r[en].length }
  }
}

/** Extracts the English-Chinese terms of a published list. */
export async function parsePack(pack: TermPack, texts: string[]): Promise<GlossaryTerm[]> {
  const all: { en: string; zh: string; rank: number }[] = []
  let since = performance.now()
  for (const t of texts) {
    for (const e of entries(pack, t)) {
      all.push(e)
      // A dictionary with 770 000 entries takes more than one second. The main process must remain responsive.
      if (all.length % 200 === 0 && performance.now() - since > 25) {
        await new Promise((r) => setImmediate(r))
        since = performance.now()
      }
    }
  }
  if (pack.format === 'ecdict') all.sort((a, b) => a.rank - b.rank)
  const out = new Map<string, GlossaryTerm>()
  for (const e of all) {
    const tgt = chineseName(e.zh)
    if (!tgt) continue
    for (const src of names(e.en)) if (!out.has(src.toLowerCase())) out.set(src.toLowerCase(), { src, tgt })
    if (out.size >= PACK_MAX) break
  }
  return [...out.values()]
}
