import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import type { GlossaryTerm } from '../shared/types'

/** Reads the text of course material. Nothing leaves this computer. */
export async function readMaterial(path: string): Promise<string> {
  const data = await readFile(path)
  switch (extname(path).toLowerCase()) {
    case '.pdf': {
      const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
      // Many Chinese PDFs name a standard character map instead of embedding one.
      const cMapUrl = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps') + '/'
      const doc = await pdf.getDocument({ data: new Uint8Array(data), cMapUrl, cMapPacked: true, useSystemFonts: true, verbosity: 0 }).promise
      const pages: string[] = []
      for (let i = 1; i <= Math.min(doc.numPages, 600); i++) {
        const c = await (await doc.getPage(i)).getTextContent()
        pages.push(c.items.map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : ' ') : '')).join(''))
      }
      await doc.loadingTask.destroy()
      return pages.join('\n')
    }
    case '.docx':
      return officeText(data, /^word\/(document|footnotes)\.xml$/, 'w')
    case '.pptx':
      return officeText(data, /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/, 'a')
    default:
      return decodeText(data)
  }
}

function officeText(data: Uint8Array, want: RegExp, ns: string): string {
  const files = unzipSync(new Uint8Array(data), { filter: (f) => want.test(f.name) && f.originalSize < 50e6 })
  return Object.values(files)
    .map((f) =>
      strFromU8(f)
        .replace(new RegExp(`</${ns}:p>`, 'g'), '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&')
    )
    .join('\n')
}

/** UTF-8 first; files saved by older Chinese Windows programs are GB18030. */
export function decodeText(data: Uint8Array): string {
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
