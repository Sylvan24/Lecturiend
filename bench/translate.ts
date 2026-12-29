/**
 * Checks the final translation of typical lecture sentences: numbers, negation, conditions, terms, formulas, code, names and
 * colloquial speech. Unlike BLEU and chrF, this finds errors that change the meaning of a sentence.
 *
 * Usage: node bench/run.mjs translate --pair en-zh --model model.gguf [--llama folder] [--device cpu|vulkan|cuda] [--threads 5,6]
 *        [--set lectures.json] [--full] [--no-context] [--no-terms] [--show] [--parallel ref.json --count 100]
 *
 * --full repeats the instruction with every sentence, as on graphics cards. bench/lectures.json contains short lectures that were written for this purpose. Every sentence has patterns that a correct
 * translation contains, and patterns that it must not contain. --parallel additionally translates a list of
 * {"en": ..., "zh": ...} and prints chrF.
 */
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { getAvailableBackendsAsync, initialize } from 'transcribe-cpp'
import { numberTerms } from '../src/engine/numbers'
import { deviceOf } from '../src/engine/recognizer'
import { isLooping, matchTerms, stripFillers } from '../src/engine/text'
import { Translator, type Turn } from '../src/engine/translator'
import type { GlossaryTerm } from '../src/shared/types'

const { values: a } = parseArgs({
  options: {
    pair: { type: 'string', default: 'en-zh' }, model: { type: 'string' }, cuda: { type: 'string' }, llama: { type: 'string', default: 'resources/llama' }, device: { type: 'string', default: 'cpu' },
    threads: { type: 'string', default: '5,6' }, 'no-context': { type: 'boolean', default: false }, 'no-terms': { type: 'boolean', default: false },
    set: { type: 'string', default: 'bench/lectures.json' }, full: { type: 'boolean', default: false }, show: { type: 'boolean', default: false }, parallel: { type: 'string' }, count: { type: 'string', default: '100' }
  }
})
type Line = [text: string, kind: string, must: string[], not?: string[]]
const [from, to] = a.pair!.split('-') as ['en' | 'zh', 'en' | 'zh']
const lectures = (JSON.parse(readFileSync(a.set!, 'utf8')) as Record<string, { terms: [string, string][]; lines: Line[] }[]>)[a.pair!]
const [write, read] = a.threads!.split(',').map(Number)

await initialize()
const gpu = a.device === 'cpu' ? null : ((await getAvailableBackendsAsync()).find((d) => d.kind === a.device) ?? null)
const mt = new Translator({
  helperPath: join(a.llama!, 'lecturiend-translate.exe'), serverPath: join(a.llama!, 'llama-server.exe'), modelPath: a.model!, device: deviceOf(gpu, a.cuda ?? null),
  threads: { write, read }, srcLang: from, tgtLang: to, terse: !a.full, strict: true,
  onRestart: (d) => console.error(d), onFatal: (d) => (console.error(d), process.exit(1))
})
await mt.start()

/** Character n-gram F-score (chrF2) of a whole set. */
function chrf(pairs: [hypothesis: string, reference: string][]): number {
  const grams = (s: string, n: number): Map<string, number> => {
    const m = new Map<string, number>()
    const c = [...s.replace(/\s+/g, '')]
    for (let i = 0; i + n <= c.length; i++) {
      const g = c.slice(i, i + n).join('')
      m.set(g, (m.get(g) ?? 0) + 1)
    }
    return m
  }
  const scores: number[] = []
  for (let n = 1; n <= 6; n++) {
    let hit = 0, h = 0, r = 0
    for (const [x, y] of pairs) {
      const [p, q] = [grams(x, n), grams(y, n)]
      for (const [g, k] of p) hit += Math.min(k, q.get(g) ?? 0)
      for (const k of p.values()) h += k
      for (const k of q.values()) r += k
    }
    const [precision, recall] = [hit / (h || 1), hit / (r || 1)]
    scores.push(precision + recall ? (5 * precision * recall) / (4 * precision + recall) : 0)
  }
  return (100 * scores.reduce((x, y) => x + y, 0)) / scores.length
}

const byKind = new Map<string, { right: number; all: number }>()
let terms = 0, termsKept = 0, loops = 0, short = 0, ms = 0, lines = 0
for (const lecture of lectures) {
  const history: Turn[] = []
  const list: GlossaryTerm[] = lecture.terms.map(([src, tgt]) => ({ src, tgt }))
  for (const [raw, kind, must, not = []] of lecture.lines) {
    const text = stripFillers(raw)
    const used = a['no-terms'] ? [] : [...numberTerms(text, to), ...matchTerms(text, list)]
    const began = performance.now()
    const out = await mt.translate({ text, background: '', history: a['no-context'] ? [] : history, terms: used })
    ms += performance.now() - began
    lines++
    history.push({ src: text, tgt: out })
    const missing = must.filter((p) => !new RegExp(p, 'i').test(out))
    const wrong = not.filter((p) => new RegExp(p, 'i').test(out))
    for (const t of matchTerms(text, list)) terms++, (termsKept += Number(out.toLowerCase().includes(t.tgt.toLowerCase())))
    loops += Number(isLooping(out))
    short += Number(out.length < text.length * (from === 'en' ? 0.18 : 1.1))
    const k = byKind.get(kind) ?? byKind.set(kind, { right: 0, all: 0 }).get(kind)!
    k.all++
    if (!missing.length && !wrong.length) k.right++
    else if (a.show) console.log(`  ${kind}: ${raw}\n    ${out}\n    ${[missing.length && `missing ${missing.join(', ')}`, wrong.length && `contains ${wrong.join(', ')}`].filter(Boolean).join('; ')}`)
  }
}
const right = [...byKind.values()].reduce((n, k) => n + k.right, 0)
console.log(`${a.pair} ${basename(a.model!)} ${gpu ? 'gpu' : 'cpu'}${a['no-context'] ? ' without context' : ''}${a['no-terms'] ? ' without terms' : ''}`)
console.log(`  correct ${right}/${lines}   ${[...byKind].map(([k, v]) => `${k} ${v.right}/${v.all}`).join('  ')}`)
console.log(`  terms kept ${termsKept}/${terms}   repeating ${loops}   possibly incomplete ${short}   ${Math.round(ms / lines)} ms per sentence`)

if (a.parallel) {
  const all = (JSON.parse(readFileSync(a.parallel, 'utf8')) as Record<'en' | 'zh', string>[]).slice(0, Number(a.count))
  const pairs: [string, string][] = []
  const history: Turn[] = []
  for (const x of all) {
    const out = await mt.translate({ text: x[from], background: '', history: a['no-context'] ? [] : history, terms: a['no-terms'] ? [] : numberTerms(x[from], to) })
    history.push({ src: x[from], tgt: out })
    if (history.length > 16) history.splice(0, history.length - 4)
    pairs.push([out, x[to]])
  }
  console.log(`  chrF ${chrf(pairs).toFixed(2)} on ${pairs.length} sentences`)
}
mt.stop()
process.exit(0)
