/**
 * Measures glossary term accuracy with and without restoring terms from the streaming transcript.
 *
 * Usage: node bench/terms.mjs terms.json stream.json ref.json refined.json...
 * Inputs are produced by bench/recognizers.mjs; set VOCAB there for models that accept a glossary.
 */
import { readFileSync } from 'node:fs'
import { restoreTerms } from '../src/engine/text.ts'
const read = (f) => JSON.parse(readFileSync(f, 'utf8'))
const [termsFile, streamFile, refFile, ...files] = process.argv.slice(2)
const terms = read(termsFile), stream = read(streamFile), ref = read(refFile)
const flat = (s) => ' ' + s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' '
const count = (s, t) => flat(s).split(flat(t)).length - 1
function score(name, texts) {
  let hit = 0, all = 0, extra = 0
  ref.forEach((r, i) => {
    for (const t of terms) {
      const want = count(r.en, t), got = count(texts[i], t)
      all += want
      hit += Math.min(want, got)
      extra += Math.max(0, got - want)
    }
  })
  console.log(name.padEnd(34), `right ${hit}/${all} = ${((100 * hit) / all).toFixed(1)} %   written where not said ${extra}`)
}
score('stream', stream.map((x) => x.text))
for (const f of files) {
  const d = read(f)
  score(f.split('/').pop(), d.map((x) => x.text))
  const fixed = d.map((x, i) => restoreTerms(stream[i].text, x.text, terms))
  score('  + terms from the stream', fixed)
  if (process.env.SHOW) fixed.forEach((x, i) => x !== d[i].text && console.log('   -', d[i].text, '\n   +', x, '\n   =', ref[i].en))
}
