/**
 * Decodes the reference sentences of a recording one by one with a single model and stores text and token probabilities.
 *
 * Usage: node bench/recognizers.mjs model.gguf audio.wav ref.json out.json [right] [device]
 * right: look-ahead of the streaming model; "-" selects offline decoding.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { getAvailableBackendsAsync, initialize, TranscribeModel } from 'transcribe-cpp'
const [file, wav, refFile, out, right = '-', dev = 'gpu'] = process.argv.slice(2)
await initialize()
const device = (await getAvailableBackendsAsync()).find((d) => d.deviceType === dev)
const model = await TranscribeModel.load(file, { device })
const s = model.createSession({ nThreads: dev === 'cpu' ? 8 : 2 })
const b = readFileSync(wav)
const at = b.indexOf('data', 12, 'latin1') + 8
const ref = JSON.parse(readFileSync(refFile, 'utf8'))
const streaming = /nemotron/.test(file)
// Optional glossary: a JSON array of terms.
const vocabulary = process.env.VOCAB ? JSON.parse(readFileSync(process.env.VOCAB, 'utf8')) : undefined
const res = []
const t0 = performance.now()
for (const r of ref) {
  const from = Math.round(r.t0 * 16000), to = Math.min((b.length - at) >> 1, Math.round(r.t1 * 16000))
  const pcm = new Float32Array(to - from)
  for (let i = 0; i < pcm.length; i++) pcm[i] = b.readInt16LE(at + (from + i) * 2) / 32768
  let snap
  if (right !== '-') {
    const st = await s.stream({ language: 'en-US', timestamps: 'token', family: { kind: 'parakeet', attContextRight: Number(right) }, vocabulary })
    await st.feed(pcm)
    await st.finalize()
    snap = { text: st.snapshot.text, tokens: st.snapshot.tokens }
    st.reset()
  } else snap = await s.run(pcm, { timestamps: model.capabilities.maxTimestampKind === 'token' ? 'token' : 'none', language: streaming ? 'en-US' : 'en', vocabulary })
  res.push({ t0: r.t0, t1: r.t1, text: snap.text, tok: snap.tokens.map((t) => [t.text, +t.p.toFixed(3), t.t0Ms]) })
}
writeFileSync(out, JSON.stringify(res))
console.log(file.split('/').pop(), right, ((performance.now() - t0) / 1000).toFixed(0), 's')
process.exit(0)
