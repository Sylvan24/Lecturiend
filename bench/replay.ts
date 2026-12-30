/**
 * Replays the recognition events of recorded live sessions through the translation layer of the engine, without audio.
 *
 * Shows whether the final translation depends on what was displayed before: every final caption is also translated on
 * its own, and both are compared. Requires results of bench/run.mjs.
 *
 * Usage: node bench/run.mjs replay --model model.gguf [--device cpu|vulkan|cuda] [--cuda ggml-cuda.dll] [--llama folder]
 *        [--mode current|no-guess|no-prefix|no-draft|alone|context|forced] [--slack n] [--range first,count] [--quick] [--show] [--out file.json] results.json ...
 *
 * Files with pairs [{ src, tgt }] can be used as well; their sentences grow word by word, and `tgt` is written as reference.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { getAvailableBackendsAsync, initialize } from 'transcribe-cpp'
import { Engine } from '../src/engine/engine'
import { deviceOf } from '../src/engine/recognizer'
import { stripFillers } from '../src/engine/text'
import { Translator, type TranslateRequest } from '../src/engine/translator'
import type { EngineEvent, Segment } from '../src/shared/types'

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', default: '.dev/models/Hy-MT3-1.8B-Q4_K_M.gguf' }, llama: { type: 'string', default: 'resources/llama' }, device: { type: 'string', default: 'vulkan' }, cuda: { type: 'string' },
    threads: { type: 'string', default: '5,6' }, mode: { type: 'string', default: 'current' }, show: { type: 'boolean', default: false }, out: { type: 'string' },
    slack: { type: 'string' }, range: { type: 'string' },
    /** Omits the independent translation of every caption. */
    quick: { type: 'boolean', default: false }
  }
})
await initialize()
const gpu = a.device === 'cpu' ? null : ((await getAvailableBackendsAsync()).find((d) => d.kind === a.device) ?? null)
if (a.device !== 'cpu' && !gpu) throw new Error(`no graphics card with ${a.device}`)
const [write, read] = a.threads!.split(',').map(Number)
const translators = new Map<string, Translator>()
async function translator(from: string, to: string): Promise<Translator> {
  const known = translators.get(from + to)
  if (known) return known
  const mt = new Translator({
    helperPath: join(a.llama!, 'lecturiend-translate.exe'), serverPath: join(a.llama!, 'llama-server.exe'), modelPath: a.model!, device: deviceOf(gpu, a.cuda ?? null),
    threads: { write, read }, srcLang: from, tgtLang: to, terse: !gpu, strict: true, onRestart: (d) => console.error(d), onFatal: (d) => (console.error(d), process.exit(1))
  })
  await mt.start()
  translators.set(from + to, mt)
  return mt
}

export interface Caption {
  /** Streaming texts in the order of their display. */
  live: string[]
  final: string
}
function captionsOf(events: { e: EngineEvent }[]): Caption[] {
  const all = new Map<number, Caption>()
  const at = (id: number): Caption => all.get(id) ?? all.set(id, { live: [], final: '' }).get(id)!
  for (const { e } of events) {
    if (e.type === 'live' && e.caption && at(e.caption.id).live.at(-1) !== e.caption.src) at(e.caption.id).live.push(e.caption.src)
    if (e.type === 'segment') at(e.segment.id).final = e.segment.src
  }
  return [...all.entries()].sort(([x], [y]) => x - y).map(([, c]) => c).filter((c) => c.final)
}

/** Captions made from sentences whose text grows word by word, for comparisons with a reference translation. */
function growing(text: string): Caption {
  const words = text.match(/[\u3400-\u9fff]|[^\s\u3400-\u9fff]+\s*/gu) ?? []
  const step = /[\u3400-\u9fff]/.test(text) ? 3 : 2
  const live: string[] = []
  for (let n = step; n < words.length; n += step) live.push(words.slice(0, n).join('').trim())
  return { live, final: text }
}

interface Reference { src: string; tgt: string }
const isReference = (x: unknown): x is Reference[] => Array.isArray(x)

const digits = (s: string): string[] => s.match(/\d+(?:[.,]\d+)*/g) ?? []
const results: { file: string; src: string; tgt: string; alone: string; live: string[]; ref?: string }[] = []
let doubts = 0, corrected = 0
let ms = 0, drafts = 0, erased = 0, atEnd = 0, shown = 0
for (const file of positionals) {
  const data = JSON.parse(readFileSync(file, 'utf8')) as Reference[] | { args: { src: string; tgt: string }; events: { e: EngineEvent }[] }
  const zh = isReference(data) && /[\u3400-\u9fff]/.test(data[0].src)
  const args = isReference(data) ? { src: zh ? 'zh' : 'en', tgt: zh ? 'en' : 'zh' } : data.args
  const [first, count] = (a.range ?? '0,1000').split(',').map(Number)
  const captions = isReference(data) ? data.slice(first, first + count).map((x) => growing(x.src)) : captionsOf(data.events)
  const mt = await translator(args.src, args.tgt)
  let final = false
  const engine = new Engine((e) => e.type === 'live' && e.caption && seen.push(e.caption.tgtStable + e.caption.tgtTentative)) as any
  let seen: string[] = []
  engine.cfg = { terms: [], liveTranslation: true, translateLater: false, eco: false, models: {}, startOffsetMs: 0, srcLang: args.src, tgtLang: args.tgt }
  Object.assign(engine, { onGpu: !!gpu, growth: args.tgt === 'zh' ? 0.42 : 3.6, vad: { silenceMs: 0 }, asr: { decodedMs: 0 }, history: { endMs: 0 } })
  // The caption is given to the translation loop here instead of by recognition.
  engine.translateLoop = async () => {}
  engine.mt = {
    failed: false,
    translate: (r: TranslateRequest) => {
      const q = { ...r }
      if (a.mode === 'no-prefix') delete q.prefix
      if (a.mode === 'no-draft') delete q.draft
      if (a.mode === 'forced' && !r.chars && r.draft) {
        const { stable } = engine.live
        if (stable && r.draft.startsWith(stable)) Object.assign(q, { prefix: stable, draft: r.draft.slice(stable.length) })
      }
      if (a.slack && !r.chars) q.slack = Number(a.slack)
      if (final && a.mode === 'alone') Object.assign(q, { history: [], draft: '', prefix: '' })
      if (final && a.mode === 'context') Object.assign(q, { draft: '', prefix: '' })
      return mt.translate(q)
    }
  }
  for (const [i, c] of captions.entries()) {
    const id = i + 1
    seen = []
    engine.nextId = id
    engine.pauseAt = engine.early = null
    for (const src of c.live) {
      engine.segmenter = { text: src, pending: [{ t0: 0 }], quietMs: () => 0 }
      engine.liveAgain = 0
      engine.showLive()
      await engine.translateLive()
      drafts++
    }
    // The pause before the end of the caption, during which the second pass has corrected the text.
    if (c.live.length) {
      Object.assign(engine, { pauseAt: 1, early: { id, pause: 1, text: c.final, complete: 9 }, heardPause: 1, liveAgain: 0 })
      if (!['no-guess', 'alone', 'context'].includes(a.mode!)) await engine.translateLive()
    }
    const segment: Segment = { id, t0: 0, t1: 1, src: c.final, tgt: engine.live.shown ?? '', done: false }
    const began = performance.now()
    final = true
    await engine.translateFinal({ segment, draft: engine.live.hypothesis })
    final = false
    ms += performance.now() - began
    if (segment.tgt !== seen.at(-1)) seen.push(segment.tgt)
    const alone = a.quick ? '' : await mt.translate({ text: stripFillers(c.final), background: '', terms: engine.references(stripFillers(c.final)) })
    results.push({ ...(isReference(data) ? { ref: data[first + i].tgt } : {}), file, src: c.final, tgt: segment.tgt, alone, live: seen })
    for (const [k, s] of seen.entries()) {
      const before = seen[k - 1] ?? ''
      let same = 0
      while (same < Math.min(s.length, before.length) && s[same] === before[same]) same++
      erased += before.length - same
      shown += s.length - same
      if (k === seen.length - 1) atEnd += before.length - same
    }
    if (i === captions.length - 1) {
      doubts += engine.effort.doubts
      corrected += engine.effort.corrected
    }
    if (a.show) console.log(`${id} ${c.final}\n   ${segment.tgt}${segment.tgt === alone ? '' : `\n   ${alone}`}`)
  }
}
/** Digits in the translation without any number in the source. */
const invented = results.filter((r) => digits(r.tgt).length > 0 && !/\d|[零一二两三四五六七八九十百千万亿]|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|\w+ty|hundred|thousand|million|billion|first|second|third)\b/i.test(r.src))
const spaces = results.filter((r) => / {2}/.test(r.tgt))
console.log(`${a.mode!.padEnd(10)} captions ${results.length}  same as alone ${results.filter((r) => r.tgt === r.alone).length}  invented numbers ${invented.length}  broken spacing ${spaces.length}  final ${(ms / results.length).toFixed(0)} ms  flicker ${(erased / Math.max(1, shown)).toFixed(3)} (end ${(atEnd / Math.max(1, shown)).toFixed(3)})  repeated ${doubts}  corrected ${corrected}`)
if (a.out) writeFileSync(a.out, JSON.stringify(results))
for (const t of translators.values()) t.stop()
process.exit(0)
