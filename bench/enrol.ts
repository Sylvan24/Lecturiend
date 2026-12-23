/**
 * Recognition of enrolled voices in another recording.
 * enrol.mjs <samples.json> <wav> <out.json> <live|blocks> <seconds>
 * samples.json: [{id, wav, spans: [[t0, t1], ...]}] in seconds. Both methods run on the GPU here to save time.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { getAvailableBackendsAsync, initialize, TranscribeModel } from 'transcribe-cpp'
import { Diarizer } from '../src/engine/diarizer'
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
if (mode === 'live') {
  // Labels as the app gives them: the live channel's identity once the tracker has settled it.
  const all = new Map<string, Turn>()
  const d = await Diarizer.load({ modelPath: process.env.DIAR_MODEL!, voicePath, gpu, threads: 2, startMs: 0, voices, slice, onSample: () => {}, onMerge: (a, b) => merged.set(a, b) })
  const keep = (): void => {
    for (const t of d.turns) if (t.t0Ms > d.settledMs - 20_000) all.set(String(t.t0Ms), t)
  }
  for (let i = 0; i < pcm.length; i += 11520) if (await d.feed(pcm.slice(i, i + 11520), true)) keep()
  await d.flush()
  keep()
  turns = [...all.values()]
} else {
  const print = voicePath ? new Voiceprint(voicePath) : null
  const session = (await TranscribeModel.load(process.env.DIAR_MODEL!, { device: gpu })).createDiarizeSession()
  const tracker = new SpeakerTracker((p) => session.run(p), undefined, undefined, print && ((p) => print.embed(p)), (a, b) => merged.set(a, b))
  tracker.seed(voices)
  for (let e = 10_000; e - 10_000 < pcm.length / 16; e += 10_000) {
    const from = Math.max(0, e - 13_000)
    turns.push(...(await tracker.track(await slice(from, e), from, e - 10_000)))
  }
}
// Earlier captions are corrected after a merge, as in the app.
for (const t of turns) while (merged.has(t.speakerId)) t.speakerId = merged.get(t.speakerId)!
writeFileSync(out, JSON.stringify(turns))
process.exit(0)
