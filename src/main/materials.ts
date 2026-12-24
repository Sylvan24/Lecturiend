import { createRequire } from 'node:module'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import type { GlossaryTerm } from '../shared/types'

/** Slides full of pictures reach a few hundred MB. Anything larger would not fit into memory with everything else. */
const FILE_MAX = 500e6
const PAGES_MAX = 600
/** Two books. More makes the search for terms slow, not better. */
const TEXT_MAX = 4e6

/** Why a document gives no text. */
export class MaterialError extends Error {
  constructor(readonly reason: 'encrypted' | 'too-large' | 'old-format') {
    super(reason)
  }
}

/** Reads the text of course material. Nothing leaves this computer. */
export async function readMaterial(path: string): Promise<string> {
  return (await readText(path)).slice(0, TEXT_MAX)
}

async function readText(path: string): Promise<string> {
  if ((await stat(path)).size > FILE_MAX) throw new MaterialError('too-large')
  const data = await readFile(path)
  switch (extname(path).toLowerCase()) {
    case '.pdf': {
      const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
      // Many Chinese PDFs name a standard character map instead of embedding one.
      const cMapUrl = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps') + '/'
      const task = pdf.getDocument({ data: new Uint8Array(data), cMapUrl, cMapPacked: true, useSystemFonts: true, verbosity: 0 })
      try {
        const doc = await task.promise
        const pages: string[] = []
        for (let i = 1, length = 0; i <= Math.min(doc.numPages, PAGES_MAX) && length < TEXT_MAX; i++) {
          // One page that cannot be read does not spoil the others.
          const c = await doc.getPage(i).then((p) => p.getTextContent()).catch(() => null)
          pages.push(joinItems(c?.items ?? []))
          length += pages[pages.length - 1].length
        }
        return pages.join('\n')
      } catch (e) {
        throw (e as Error).name === 'PasswordException' ? new MaterialError('encrypted') : e
      } finally {
        await task.destroy()
      }
    }
    case '.docx':
      return officeText(data, /^word\/(document|footnotes)\.xml$/, 'w')
    case '.pptx':
      return officeText(data, /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/, 'a')
    default:
      return decodeText(data)
  }
}

/** Chinese is set piece by piece; a space between two pieces would tear words apart. */
function joinItems(items: object[]): string {
  let out = ''
  for (const t of items) {
    if (!('str' in t) || typeof t.str !== 'string') continue
    if (out && !/\s$/.test(out) && !(HAN.test(out.slice(-1)) && HAN.test(t.str[0] ?? ''))) out += ' '
    out += t.str + ('hasEOL' in t && t.hasEOL ? '\n' : '')
  }
  return out
}

const HAN = /[\u3400-\u9fff]/
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }

function officeText(data: Uint8Array, want: RegExp, ns: string): string {
  // Not a zip but the older container: a document with a password, or one from before 2007 under a new name.
  if (data[0] === 0xd0 && data[1] === 0xcf) {
    throw new MaterialError(Buffer.from(data.buffer, data.byteOffset, data.byteLength).includes(Buffer.from('EncryptedPackage', 'utf16le')) ? 'encrypted' : 'old-format')
  }
  let left = 100e6
  const files = unzipSync(new Uint8Array(data), { filter: (f) => want.test(f.name) && (left -= f.originalSize) > 0 })
  const page = (name: string): number => Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0)
  return Object.entries(files)
    .sort(([a], [b]) => page(a) - page(b))
    .map(([, f]) =>
      strFromU8(f)
        // Text boxes are in the file twice, the second time for older programs.
        .replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '')
        .replace(new RegExp(`</${ns}:p>|<${ns}:br\\b[^>]*>`, 'g'), '\n')
        .replace(new RegExp(`<${ns}:tab\\b[^>]*>`, 'g'), ' ')
        .replace(/<[^>]+>/g, '')
        .replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) => {
          if (name) return ENTITIES[name] ?? all
          const code = hex ? parseInt(hex, 16) : Number(dec)
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
        })
    )
    .join('\n')
}

/** UTF-8 first; files saved by older Chinese Windows programs are GB18030. */
export function decodeText(data: Uint8Array): string {
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('gb18030').decode(data)
  }
}

/** Parses "term<sep>translation" lines; CSV quoting, tabs, "=" and arrows are accepted. */
export function parseGlossary(text: string): GlossaryTerm[] {
  const out: GlossaryTerm[] = []
  for (const raw of text.replace(/^\ufeff/, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    let cells: string[]
    if (line.includes('\t')) cells = line.split('\t')
    else if (/\s*(?:=>|->|→|=)\s*/.test(line) && !line.includes(',')) cells = line.split(/\s*(?:=>|->|→|=)\s*/)
    else cells = [...line.matchAll(/("(?:[^"]|"")*"|[^,，]*)(?:[,，]|$)/g)].map((m) => m[1].replace(/^"|"$/g, '').replace(/""/g, '"'))
    const [src, tgt] = cells.map((c) => c.trim().replace(/^"|"$/g, ''))
    if (src && src.length <= 80) out.push({ src, tgt: tgt ?? '' })
  }
  if (out.length && /^(source|term|src|english|原文|术语|英文)$/i.test(out[0].src)) out.shift()
  return out
}

const COMMON = new Set(
  `a about above across after again against all almost along already also although always am among an and another any are around as at away back be because been before began behind being below between both but by call called came can cannot case chapter class come contents copyright could course day did different do does done down due during each edition either else end enough etc even ever every example exam exercise fact far few figure final find first five following for form found four from full further gave general get give given go goes good great had half hand has have he her here high him his homework hour how however i if important in instead into introduction is it its itself just keep kind know known large last later lecture left less let like likely line little long look low made main make many may me mean means might more most much must my name near need never new next no nor not note notes nothing now number of off office often old on once one only open or order other others our out over own page part particular people per perhaps place point possible problem professor put quite rather real really reading right said same say second section see seem several shall she should show shown side similar simple since slide slides small so some something sometimes start state still such summary syllabus table take than that the their them then there therefore these they thing things think this those though three through thus time to today together too took toward true try turn two type under university until up upon us use used useful uses using usually value very view want was way we week weeks well went were what when where whether which while who whole why will with within without word work works would write year yes yet you your able based become gives gave change common consider defined describe discuss effect following help idea include including information large level method new provide question result review set step study system term test topic understand value various`.split(
    /\s+/
  )
)

/** Everyday nouns that are still fine in the middle of a term: "singular value decomposition". */
const INNER = new Set('value point order state number level line part set system time form change term test problem type large small high low real general'.split(' '))

/** Characters that hold Chinese sentences together. No term contains one of them. */
const GLUE = new Set('的了是在与及而但就都也很没这那其之于把被让吗呢吧啊们我你他她它您哪谁么怎')
/** Others are part of many terms, such as 向量 and 对称, but no term begins or ends with these. */
const NO_START = new Set('和或到由则若如以为并使令即既又再还更最只仅才已曾所将给得着过来去个种些时后中上下里')
const NO_END = new Set('和或到由则若如以为并使令即既又再还更最只仅才已曾所将给得着个种些从向对当每各某该此不可能会要需请')
/** Common words that repeat in every course. */
const COMMON_ZH = new Set('问题 方法 内容 部分 情况 进行 通过 根据 例如 比如 因此 所以 但是 然后 同学 老师 课程 课堂 作业 考试 练习 习题 参考 目录 章节 第章 小结 总结 介绍 概述 说明 注意 定义 性质 结果 过程 特点 作用 关系 条件 基本 主要 重要 具体 一般 常见 不同 相同 其他 大家 今天 我们 他们 知识 学习 教学 教材 大学 学院 图片 表格 示例 案例 思考 讨论 目标 要点 重点 难点 步骤 分析 研究 实现 提高 增加 减少 产生 形成 包括 属于 表示 表明 认为 发现 需要 可能 可以 应用 使用 利用 结构 系统 数据 信息 技术 理论 模型 计算 方式 类型 形式 对象 功能 特征 影响 变化 发展'.split(' '))

/**
 * Technical words in Chinese text, which has no spaces: strings that repeat, whose characters belong together more than chance
 * would have it, and whose neighbours on both sides vary, which they do not inside a longer word.
 */
export function extractChineseTerms(text: string, limit = 80): string[] {
  const runs = (text.match(/[\u3400-\u9fff]+/g) ?? []).flatMap((r) => {
    let part = ''
    const out: string[] = []
    for (const c of r) {
      if (!GLUE.has(c)) part += c
      else {
        // The character itself remains as a neighbour that varies.
        if (part.length > 1) out.push(part)
        part = ''
      }
    }
    return part.length > 1 ? [...out, part] : out
  })
  const count = new Map<string, number>()
  const near = new Map<string, [Set<string>, Set<string>]>()
  let total = 0
  for (const r of runs) {
    total += r.length
    for (let i = 0; i < r.length; i++) {
      for (let n = 1; n <= 8 && i + n <= r.length; n++) {
        const w = r.slice(i, i + n)
        count.set(w, (count.get(w) ?? 0) + 1)
        if (n < 2) continue
        const [left, right] = near.get(w) ?? near.set(w, [new Set(), new Set()]).get(w)!
        // The end of a run counts as a new neighbour each time.
        left.add(r[i - 1] ?? `<${Math.min(left.size, 4)}`)
        right.add(r[i + n] ?? `>${Math.min(right.size, 4)}`)
      }
    }
  }
  const p = (w: string): number => count.get(w)! / total
  const found: { w: string; n: number; s: number }[] = []
  for (const [w, n] of count) {
    if (w.length < 2 || n < 3 || COMMON_ZH.has(w) || NO_START.has(w[0]) || NO_END.has(w[w.length - 1])) continue
    const [left, right] = near.get(w)!
    if (left.size < 2 || right.size < 2) continue
    let bond = Infinity
    for (let i = 1; i < w.length; i++) bond = Math.min(bond, Math.log(p(w) / (p(w.slice(0, i)) * p(w.slice(i)))))
    if (bond < 1.5) continue
    // Longer strings are more likely terms than two characters, which are mostly everyday words.
    found.push({ w, n, s: Math.log2(1 + n) * (w.length === 2 ? 0.5 : w.length === 3 ? 1 : 1.3) * Math.min(bond, 6) })
  }
  found.sort((a, b) => b.s - a.s)
  const kept: typeof found = []
  for (const f of found) {
    if (kept.some((k) => (k.w.includes(f.w) && f.n <= k.n * 1.5) || (f.w.includes(k.w) && [...COMMON_ZH].some((c) => f.w === k.w + c || f.w === c + k.w)))) continue
    kept.push(f)
    if (kept.length >= limit) break
  }
  return kept.map((k) => k.w)
}

const singular = (w: string): string => (/[^su]s$/i.test(w) && w.length > 4 ? w.slice(0, -1) : w)

/**
 * Picks likely technical terms from course material: acronyms, repeated
 * multi-word phrases and repeated long or rare words, ranked by how often they
 * occur weighted by how specific they look.
 */
export function extractTerms(text: string, limit = 80): string[] {
  const clean = text
    .replace(/https?:\S+|\S+@\S+/g, ' ')
    .replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, '$1$2')
    .replace(/[’]/g, "'")
  const score = new Map<string, { form: Map<string, number>; n: number; w: number }>()
  const add = (form: string, weight: number): void => {
    const words = form.split(' ')
    const key = [...words.slice(0, -1), singular(words[words.length - 1])].join(' ').toLowerCase()
    const e = score.get(key) ?? { form: new Map(), n: 0, w: weight }
    e.n++
    const shown = words.map((w, i) => (i === words.length - 1 ? singular(w) : w)).join(' ')
    e.form.set(shown, (e.form.get(shown) ?? 0) + 1)
    score.set(key, e)
  }
  for (const chunk of clean.split(/[\n.,;:!?()[\]{}"“”•|/\\]+/)) {
    const words = chunk.match(/[\p{Script=Latin}][\p{Script=Latin}\p{N}'-]*/gu) ?? []
    for (let i = 0; i < words.length; i++) {
      const w = words[i]
      const low = w.toLowerCase()
      if (/^[A-Z][A-Z0-9-]{1,7}s?$/.test(w)) add(w.replace(/s$/, ''), 2.2)
      else if (w.length >= 6 && !COMMON.has(low) && !COMMON.has(singular(low))) add(w, w.length >= 9 ? 1 : 0.6)
      for (const n of [2, 3]) {
        const g = words.slice(i, i + n)
        const everyday = (x: string): boolean => COMMON.has(x.toLowerCase()) || COMMON.has(singular(x.toLowerCase()))
        if (g.length < n || g.some((x) => x.length < 3 || /\d/.test(x)) || everyday(g[0]) || everyday(g[n - 1])) continue
        if (n === 3 && everyday(g[1]) && !INNER.has(g[1].toLowerCase())) continue
        if (/(?:ly|ing|ed)$/.test(g[n - 1].toLowerCase())) continue
        add(g.join(' '), n === 2 ? 2.4 : 3)
      }
    }
  }
  const ranked = [...score.entries()]
    .filter(([k, e]) => e.n >= (k.includes(' ') || e.w > 2 ? 2 : 3))
    .map(([key, e]) => ({ key, n: e.n, s: e.w * Math.log2(1 + e.n), form: [...e.form].sort((a, b) => b[1] - a[1])[0][0] }))
    .sort((a, b) => b.s - a.s)
  const kept: typeof ranked = []
  for (const r of ranked) {
    // Drop a fragment that mostly occurs inside a longer phrase already kept, and vice versa.
    if (kept.some((k) => ` ${k.key} `.includes(` ${r.key} `) && r.n <= k.n * 1.5)) continue
    if (kept.some((k) => ` ${r.key} `.includes(` ${k.key} `) && r.n < k.n * 0.5)) continue
    kept.push(r)
    if (kept.length >= limit) break
  }
  return kept.map((r) => r.form)
}
