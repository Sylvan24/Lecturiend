import type { GlossaryTerm } from '../shared/types'
import { chineseValue, digitsOf } from './numbers'
import { distance, foreignLetters, isLooping, units } from './text'

/**
 * Inexpensive checks of a finished translation against its source.
 *
 * A finding is a reason to translate the sentence again, never proof of an error and never a reason to edit the text.
 * Numbers are therefore compared by value (三亿五千万, 350 million and 350,000,000 are equal), and expressions that may or
 * may not be written as a number, such as "one" or "March", can explain a number on the other side but are not required.
 */
export type Risk = 'number' | 'script' | 'negation' | 'length' | 'repetition' | 'term' | 'leak'

interface Amounts {
  /** Values that the other side has to contain. */
  firm: number[]
  /** Values that the other side may contain. */
  loose: number[]
}

const SCALE: Record<string, number> = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 }
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth']
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const WORDS = new Map<string, number>([
  ...ONES.map((w, i): [string, number] => [w, i]), ...TENS.map((w, i): [string, number] => [w, 20 + 10 * i]), ...ORDINALS.map((w, i): [string, number] => [w, i + 1]),
  ...TENS.flatMap((w, i): [string, number][] => [[w.slice(0, -1) + 'ieth', 20 + 10 * i], [w.slice(0, -1) + 'ies', 20 + 10 * i]])
])
const LOOSE = new Map<string, number[]>([
  ...MONTHS.map((w, i): [string, number[]] => [w, [i + 1]]),
  ['once', [1]], ['twice', [2]], ['double', [2]], ['pair', [2]], ['both', [2]], ['couple', [2]], ['squared', [2]], ['square', [2]], ['cubed', [3]], ['cube', [3]], ['triple', [3]], ['dozen', [12]],
  ['half', [2, 0.5, 50, 30]], ['quarter', [4, 0.25, 25, 15]], ['quarters', [4, 0.75, 75]], ['noon', [12]], ['midnight', [12, 0]], ['decade', [10]], ['decades', [10]], ['century', [100]], ['oh', [0]], ['a', [1]], ['an', [1]], ['only', [1]]
])
/** Loose readings of Chinese words. */
const LOOSE_ZH: [RegExp, number[]][] = [[/半/, [2, 0.5, 50, 30]], [/平方/, [2]], [/立方/, [3]], [/[双俩]/, [2]], [/倍/, [2]], [/正午|中午/, [12]], [/午夜/, [12, 0]], [/刻/, [15]], [/唯一|首|单/, [1]], [/世纪/, [100]]]

/** "two hundred and fifty thousand" as one value; also returns its position after the last word used. */
function spelled(words: string[], at: number): { value: number; end: number; parts: number } | null {
  let total = 0, group = 0, i = at, parts = 0, last = Infinity
  for (; i < words.length; i++) {
    const w = words[i]
    const n = WORDS.get(w)
    if (n !== undefined) {
      // "twenty five" is one number, "five six" and "nineteen ninety" are not.
      if (group % 100 && !(last >= 20 && last < 100 && n < 10)) break
      if (last < 10) break
      group += n
      last = n
    } else if (SCALE[w] && (parts || w !== 'hundred')) {
      if (!parts) break
      if (w === 'hundred') group *= 100
      else {
        total += (group || 1) * SCALE[w]
        group = 0
      }
      last = Infinity
    } else if (w === 'and' && parts && SCALE[words[i - 1]] && WORDS.has(words[i + 1])) continue
    else break
    parts++
  }
  return parts ? { value: total + group, end: i, parts } : null
}

const DIGITS = /\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g
const UNIT_AFTER = /^[\s-]*(hundred|thousand|million|billion|trillion|万亿|亿|万|千(?!兆|克|米|瓦)|百(?!分)|[kKMBT](?![\p{L}]))/u
const UNIT: Record<string, number> = { ...SCALE, 万亿: 1e12, 亿: 1e8, 万: 1e4, 千: 1e3, 百: 100, k: 1e3, K: 1e3, M: 1e6, B: 1e9, T: 1e12 }
const NUMERALS = /[零〇一二两三四五六七八九十百千万亿点]+/gu

/** 20世纪90年代, 二十世纪九十年代 */
const DECADE = /(\d+|[一二十]+)\s*世纪\s*(\d0|[一二三四五六七八九]十)\s*年代/g
/** Approximate values: two consecutive digits, optionally with a common unit. */
const ABOUT = /(?<![零〇一二两三四五六七八九十百千万亿])([一二两三四五六七八])([二三四五六七八九])([十百千万亿]?)(?![零〇一二两三四五六七八九十百千万亿])/g
const parse = (s: string): number => (/\d/.test(s) ? Number(s) : (chineseValue(s) ?? NaN))

export function amounts(original: string): Amounts {
  const firm: number[] = []
  const loose: number[] = []
  const text = original.replace(/[⁰¹²³⁴-⁹₀-₉]/g, (c) => ` ${c.normalize('NFKC')} `).replace(DECADE, (_, century: string, years: string) => {
    loose.push(parse(century), parse(years))
    return `${(parse(century) - 1) * 100 + parse(years)}年代`
  })
  let rest = text.replace(DIGITS, (m, at: number) => {
    const v = Number(m.replaceAll(',', ''))
    const unit = UNIT_AFTER.exec(text.slice(at + m.length))?.[1]
    if (unit) {
      firm.push(v * UNIT[unit])
      loose.push(v)
    } else firm.push(v)
    return '#'
  })
  // 两三辆, 二三十人
  rest = rest.replace(ABOUT, (m, x: string, y: string, scale: string) => {
    const [p, q, unit] = [digitsOf(x)!, digitsOf(y)!, scale ? (chineseValue(`一${scale}`) ?? 1) : 1]
    if (q !== p + 1) return m
    loose.push(p, q, p * unit, q * unit)
    return ' '
  })
  for (const [m] of rest.matchAll(NUMERALS)) {
    if (m.length === 1) {
      const v = digitsOf(m) ?? (m === '十' ? 10 : null)
      if (v !== null) loose.push(v)
      continue
    }
    const value = digitsOf(m) ?? chineseValue(m)
    // 十几, 几百 and 万一 have no value; idioms such as 一五一十 rarely have one either.
    if (value === null) for (const c of m) loose.push(digitsOf(c) ?? 0)
    else if (value >= 10 && !/^[点万千百亿]/.test(m)) firm.push(value)
    else loose.push(value)
  }
  if (/[\u3400-\u9fff]/.test(text)) for (const [re, v] of LOOSE_ZH) if (re.test(text)) loose.push(...v)
  rest = rest.toLowerCase()
  const words = rest.match(/[a-z]+|#/g) ?? []
  for (let i = 0; i < words.length; ) {
    const n = spelled(words, i)
    if (!n) {
      loose.push(...(LOOSE.get(words[i]) ?? []))
      // "a thousand", "per million"
      if (SCALE[words[i]]) loose.push(SCALE[words[i]])
      i++
      continue
    }
    const tail = words[n.end] === 'point' ? spelled(words, n.end + 1) : null
    if (tail) {
      let decimals = '', at = n.end + 1
      for (let d: typeof tail | null = tail; d && d.value < 100; d = spelled(words, at)) decimals += d.value, (at = d.end)
      firm.push(Number(`${n.value}.${decimals || 0}`))
      i = Math.max(at, n.end + 1)
      continue
    }
    // Years and codes are read in parts: "nineteen ninety", "ten twenty four".
    const next = spelled(words, n.end)
    if (next && n.value >= 10 && n.value < 100 && next.value < 100 && next.parts + n.parts <= 4) loose.push(n.value * 100 + next.value, n.value, next.value)
    else (n.value >= 20 && n.parts > 1 ? firm : loose).push(n.value)
    i = n.end
  }
  return { firm, loose }
}

const same = (x: number, y: number): boolean => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x))

/** Whether the numbers of both texts can belong to each other. */
export function numbersAgree(src: string, tgt: string): boolean {
  const [a, b] = [amounts(src), amounts(tgt)]
  const explained = (v: number, by: Amounts): boolean =>
    [...by.firm, ...by.loose].some((x) => same(x, v)) ||
    // 90年代 and 1990s, 百分之五 and 0.05
    by.firm.some((x) => (x >= 1000 && x < 2100 && same(x % 100, v)) || (v >= 1000 && v < 2100 && same(v % 100, x)) || same(x, v * 100) || same(x * 100, v))
  return b.firm.every((v) => explained(v, a)) && a.firm.every((v) => explained(v, b))
}

const NOT_EN = /\b(?:not|no|never|none|nothing|nobody|nor|neither|cannot|without|unless|hardly|rarely|barely|fail(?:s|ed)? to|instead|rather than|other than|except)\b|n['’]t\b|\b(?:un|in|im|ir|non|dis)[a-z-]{4,}|less\b/i
const NOT_ZH = /[不没無无非未否别勿莫免缺失]|除非|而是/
/** Clear negations only; many others have an equivalent without one. */
const CLEAR_EN = /\b(?:not|never|cannot|nobody|nothing)\b|n['’]t\b/i
const CLEAR_ZH = /不是|不会|不能|没有|从未|并非|并不|不可能|不要|无法/
const TAG = /(?:\b(?:is|are|was|were|do|does|did|can|could|would|should|have|has)n['’]t\s+(?:it|they|you|we|he|she|i)\b|\bnot only\b|\bwhy (?:not|don['’]t)\b)|(?:是不是|会不会|能不能|有没有|要不要|对不对|好不好|不仅|不但|不断|差不多|不同|不过|不管|不论)/gi

export interface Context {
  /** Terms prescribed for this sentence. */
  terms?: GlossaryTerm[]
  /** The preceding sentence and its translation. */
  before?: { src: string; tgt: string }
}

const LEAK = /【(?:背景信息|待翻译文本)】|\[(?:Background Information|Source Text)\]|参考下面的翻译|将以下文本翻译|注意只需要输出|Reference the following translations|Translate the following text|without any additional explanation/i

export function risksOf(src: string, tgt: string, tgtLang: string, { terms = [], before }: Context = {}): Risk[] {
  const found: Risk[] = []
  const zh = tgtLang === 'zh'
  if (LEAK.test(tgt)) found.push('leak')
  if (!numbersAgree(src, tgt)) found.push('number')
  const own = new Set(src)
  if (foreignLetters(tgt).some((c) => !own.has(c)) || (!zh && /\p{Script=Han}/u.test(tgt))) found.push('script')
  const [a, b] = [src.replace(TAG, ' '), tgt.replace(TAG, ' ')]
  if ((zh ? CLEAR_EN : CLEAR_ZH).test(a) && !(zh ? NOT_ZH : NOT_EN).test(tgt)) found.push('negation')
  else if ((zh ? CLEAR_ZH : CLEAR_EN).test(b) && !(zh ? NOT_EN : NOT_ZH).test(src)) found.push('negation')
  const [n, m] = [units(src).length, units(tgt).length]
  // Chinese characters per English word; short sentences vary more.
  const ratio = zh ? m / Math.max(1, n) : n / Math.max(1, m)
  if (!m || (Math.max(n, m) >= 8 && (ratio < 0.65 || ratio > 4.2))) found.push('length')
  if ((isLooping(tgt) && !isLooping(src)) || (before && m >= 4 && tgt === before.tgt && distance(src, before.src) > 0.5)) found.push('repetition')
  if (terms.some((t) => !tgt.toLowerCase().includes(t.tgt.toLowerCase()))) found.push('term')
  return found
}
