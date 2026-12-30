import type { GlossaryTerm } from '../shared/types'

/**
 * Large numbers for the translation model.
 *
 * Chinese counts in steps of ten thousand (万, 亿), English in steps of one thousand (million, billion). Small translation
 * models often convert between them incorrectly: 三亿五千万 became "335 million". The conversion is therefore computed here
 * and given to the model like an entry of the glossary.
 */

const DIGITS = '零一二三四五六七八九'
const digit = (c: string): number => (c === '两' ? 2 : c === '〇' ? 0 : DIGITS.indexOf(c))
const STEPS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

/** Value of a sequence of single digits, such as 一九七九 or 二零二六, or null. */
export function digitsOf(s: string): number | null {
  const all = [...s].map(digit)
  return all.every((d) => d >= 0) ? Number(all.join('')) : null
}

/** Value of a Chinese numeral below ten thousand, such as 三千五百 or 1200, or null. */
function small(s: string): number | null {
  if (/^\d[\d,]*(?:\.\d+)?$/.test(s)) return Number(s.replaceAll(',', ''))
  const [whole, fraction] = s.split('点')
  let sum = 0
  let last = 0
  let step = 0
  for (const c of whole) {
    const unit = STEPS[c]
    if (unit) {
      sum += (last || 1) * unit
      step = unit
      last = 0
    } else if (digit(c) < 0 || last) return null
    else {
      last = digit(c)
      if (last === 0) step = 0
    }
  }
  // 三千五 means 3500, but 三千零五 means 3005.
  sum += last * (step >= 100 ? step / 10 : 1)
  if (fraction === undefined) return sum
  const tail = [...fraction].map(digit)
  return tail.length && tail.every((d) => d >= 0) ? sum + Number(`0.${tail.join('')}`) : null
}

const ZH_UNITS: Record<string, number> = { 万: 1e4, 亿: 1e8, 万亿: 1e12 }
const ZH_PART = '(?:\\d[\\d,]*(?:\\.\\d+)?|[零〇一二两三四五六七八九十][零〇一二两三四五六七八九十百千]*(?:点[零〇一二三四五六七八九]+)?)'
/** Vague amounts (几千万, 数亿), fractions (万分之一) and idioms (万一, 千万不要) are left to the model. */
const ZH_LARGE = new RegExp(`(?<![几数好多第\\d.点零〇一二两三四五六七八九十百千万亿])(?:${ZH_PART}(?:万亿|亿|万))+(?:${ZH_PART}(?![\\d百千十]))?(?!分之|[几数万亿])`, 'gu')

export function chineseValue(s: string): number | null {
  let sum = 0
  let unit = Infinity
  const parts = [...s.matchAll(new RegExp(`(${ZH_PART})(万亿|亿|万)?`, 'gu'))]
  for (const [i, [, number, name]] of parts.entries()) {
    const n = small(number)
    const u = name ? ZH_UNITS[name] : 1
    if (n === null || u >= unit) return null
    // 两万五 means 25,000. A single digit after a unit counts in tenths of it.
    sum += !name && i && /^[一二三四五六七八九]$/.test(number) ? (n * unit) / 10 : n * u
    unit = u
  }
  return sum
}

const decimal = (v: number): string => String(Number(v.toFixed(4)))
/** Shortest exact form, or null if the number would have to be rounded. */
function scaled(v: number, units: [number, string][], digits: number, limit: number): string | null {
  for (const [size, name] of units) {
    if (v < size) continue
    const n = v / size
    if (n < limit && Math.abs(Number(n.toFixed(digits)) - n) < 1e-9) return decimal(n) + name
  }
  return null
}

const toEnglish = (v: number): string => (v >= 1e6 && scaled(v, [[1e12, ' trillion'], [1e9, ' billion'], [1e6, ' million']], 3, 1e3)) || Math.round(v).toLocaleString('en-US')
const toChinese = (v: number): string => scaled(v, [[1e12, '万亿'], [1e8, '亿'], [1e4, '万']], 4, 1e4) ?? decimal(v)

const EN_UNITS: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 }
const EN_LARGE = /(?<![\d.,])(\d[\d,]*(?:\.\d+)?)[\s-](thousand|million|billion|trillion)(?![\p{L}\p{N}])/giu

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const ZH_DATE = /(?<![\d零〇一二三四五六七八九十])(\d{1,2}|[一二三四五六七八九十]{1,2})月(\d{1,2}|[一二三四五六七八九十]{1,3})[日号]/gu

/** Spoken decimals below 0.1, whose zeros small models miscount. Before 分 it is a time of day. */
const ZH_SMALL = /(?<![零〇一二三四五六七八九十百千万亿])[零〇]点([零〇][零〇一二三四五六七八九]*[一二三四五六七八九])(?![零〇一二三四五六七八九十百千万亿分])/gu

/** Conversions of large numbers and small decimals in the text, and of Chinese dates, whose month small models occasionally confuse. */
export function numberTerms(text: string, tgtLang: string): GlossaryTerm[] {
  const out = new Map<string, GlossaryTerm>()
  if (tgtLang === 'en') {
    for (const [src] of text.matchAll(ZH_LARGE)) {
      const v = chineseValue(src)
      if (v !== null && v >= 1e4) out.set(src, { src, tgt: toEnglish(v) })
    }
    for (const [src, digits] of text.matchAll(ZH_SMALL)) out.set(src, { src, tgt: `0.${[...digits.replaceAll('〇', '零')].map((c) => '零一二三四五六七八九'.indexOf(c)).join('')}` })
    for (const [src, month, day] of text.matchAll(ZH_DATE)) {
      const [m, d] = [small(month), small(day)]
      if (m && d && m <= 12 && d <= 31) out.set(src, { src, tgt: `${MONTHS[m - 1]} ${d}` })
    }
  } else if (tgtLang === 'zh') {
    for (const [src, number, unit] of text.matchAll(EN_LARGE)) {
      const v = Number(number.replaceAll(',', '')) * EN_UNITS[unit.toLowerCase()]
      if (v >= 1e4) out.set(src, { src, tgt: toChinese(v) })
    }
  }
  return [...out.values()]
}
