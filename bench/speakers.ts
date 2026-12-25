/**
 * Runs the speaker tracker over a WAV file.
 *
 * Usage: speakers.mjs <wav> <out.json> <cpu|gpu> <threads> <seconds> <hopMs> <sampleMs> <contextMs>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { getAvailableBackendsAsync, initialize, TranscribeModel } from 'transcribe-cpp'
import { DEFAULT_TRACKER, SpeakerTracker, type Turn } from '../src/engine/speakers'
import { Voiceprint } from '../src/engine/voiceprint'

const [wav, out, be, threads, sec, hop, sampleMs, contextMs] = process.argv.slice(2)
const b = readFileSync(wav)
const at = b.indexOf('data', 12, 'latin1') + 8
const pcm = new Float32Array(Math.min((b.length - at) >> 1, +sec * 16000)).map((_, i) => b.readInt16LE(at + i * 2) / 32768)
await initialize()
const device = (await getAvailableBackendsAsync()).find((d) => d.deviceType === be)
const model = await TranscribeModel.load(process.env.DIAR_MODEL!, { device })
const session = model.createDiarizeSession({ nThreads: +threads })
const opt = { ...DEFAULT_TRACKER, sampleMs: +sampleMs, newSpeakerMs: +(process.argv[10] ?? DEFAULT_TRACKER.newSpeakerMs), check: +hop >= 60_000 }
const print = process.env.VOICE_MODEL ? new Voiceprint(process.env.VOICE_MODEL) : null
const tracker = new SpeakerTracker((p) => session.run(p), { embed: print && ((p) => print.embed(p)) }, opt)
const turns: Turn[] = []
const c0 = process.cpuUsage()
const t0 = performance.now()
let slowest = 0
for (let e = +hop; e - +hop < pcm.length / 16; e += +hop) {
  const from = Math.max(0, e - +hop - +contextMs)
  const t = performance.now()
  turns.push(...(await tracker.track(pcm.slice(from * 16, e * 16), from, e - +hop)))
  slowest = Math.max(slowest, performance.now() - t)
}
const wall = performance.now() - t0
const c = process.cpuUsage(c0)
const audio = pcm.length / 16
for (const t of turns) t.speakerId = tracker.current(t.speakerId)
writeFileSync(out, JSON.stringify(turns))
console.log(`x${(audio / wall).toFixed(1)}  cores ${((c.user + c.system) / 1e3 / audio).toFixed(3)}  slowest ${slowest | 0} ms  rss ${process.memoryUsage().rss >> 20} MB`)
process.exit(0)
