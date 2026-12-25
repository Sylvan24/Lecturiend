/**
 * Measures recognition of enrolled voices in another recording.
 *
 * Usage: enrol.mjs <samples.json> <wav> <out.json> <gpu|cpu> <seconds>
 * samples.json: [{id, wav, spans: [[t0, t1], ...]}], in seconds.
 * The mode selects the step length only; both modes run on the GPU.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { getAvailableBackendsAsync, initialize, TranscribeModel } from 'transcribe-cpp'
import { SpeakerTracker, type Turn } from '../src/engine/speakers'
import { Voiceprint } from '../src/engine/voiceprint'

const [list, wav, out, mode, sec] = process.argv.slice(2)
const load = (p: string): Float32Array => {
  const b = readFileSync(p)
  const at = b.indexOf('data', 12, 'latin1') + 8
  return new Float32Array((b.length - at) >> 1).map((_, i) => b.readInt16LE(at + i * 2) / 32768)
}
const voicePath = process.env.VOICE_MODEL || null
const voices = (JSON.parse(readFileSync(list, 'utf8')) as { id: number; wav: string; spans: [number, number][] }[]).map((v) => {
  const a = load(v.wav)
  const pcm = Float32Array.from(v.spans.flatMap(([x, y]) => [...a.subarray(x * 16000, y * 16000)]))
  return { id: v.id, pcm, score: pcm.length / 16, enrolled: true }
})
const pcm = load(wav).subarray(0, +sec * 16000)
const slice = async (a: number, b: number): Promise<Float32Array> => pcm.slice(Math.round(a * 16), Math.round(b * 16))
await initialize()
const gpu = (await getAvailableBackendsAsync()).find((d) => d.deviceType === 'gpu')!
let turns: Turn[] = []
const merged = new Map<number, number>()
const embed = voicePath ? new Voiceprint(voicePath) : null
const session = (await TranscribeModel.load(process.env.DIAR_MODEL!, { device: gpu })).createDiarizeSession()
const tracker = new SpeakerTracker((p) => session.run(p), {
  embed: embed && ((p) => embed.embed(p)),
  onMerge: (a, b) => merged.set(a, b)
})
tracker.seed(voices)
const [hop, context] = mode === 'gpu' ? [5000, 8000] : [10_000, 3000]
for (let e = hop; e - hop < pcm.length / 16; e += hop) {
  const from = Math.max(0, e - hop - context)
  turns.push(...(await tracker.track(await slice(from, e), from, e - hop)))
}
// Earlier captions are corrected after a merge, as in the application.
for (const t of turns) while (merged.has(t.speakerId)) t.speakerId = merged.get(t.speakerId)!
writeFileSync(out, JSON.stringify(turns))
process.exit(0)
