/**
 * End-to-end benchmark: plays a WAV file through the real engine and records every event.
 *
 * Usage: node bench/run.mjs --wav x.wav --tier quality --speed 1 --seconds 180 --out result.json
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { getAvailableBackendsAsync } from 'transcribe-cpp'
import { BatchEngine } from '../src/engine/batch'
import { Engine } from '../src/engine/engine'
import { Recorder } from '../src/engine/recorder'
import { model, TIERS } from '../src/shared/catalog'
import type { EngineEvent, TierId } from '../src/shared/types'

const { values: a } = parseArgs({
  options: {
    wav: { type: 'string' },
    tier: { type: 'string', default: 'quality' },
    speed: { type: 'string', default: '1' },
    seconds: { type: 'string', default: '0' },
    models: { type: 'string', default: '.dev/models' },
    llama: { type: 'string', default: 'resources/llama/llama-server.exe' },
    out: { type: 'string', default: '.dev/bench-result.json' },
    src: { type: 'string', default: 'en' },
    tgt: { type: 'string', default: 'zh' },
    terms: { type: 'string', default: '' },
    /** Alternative refinement model from the models folder. */
    refine: { type: 'string', default: '' },
    /** Files only: second model that supplies the words, aligned to the timestamps of the first. */
    wording: { type: 'string', default: '' },
    norefine: { type: 'boolean', default: false },
    nomt: { type: 'boolean', default: false },
    nolive: { type: 'boolean', default: false },
    later: { type: 'boolean', default: false },
    eco: { type: 'boolean', default: false },
    /** Transcribes the finished recording like a file import; ignores --speed. */
    batch: { type: 'boolean', default: false },
    nospeakers: { type: 'boolean', default: false },
    /** gpu, igpu or cpu for all stages, or a list for streaming, refinement and translation, such as igpu,igpu,cpu. */
    device: { type: 'string', default: '' },
    /** Measures energy: idle intervals of 6 s before and after the run are subtracted. */
    energy: { type: 'boolean', default: false }
  }
})
const tier = TIERS[a.tier as TierId]
const place = (a.device || (tier.gpu ? 'gpu' : 'cpu')).split(',')
while (place.length < 3) place.push(place[0])
const backends = await getAvailableBackendsAsync()
const at = (type: string): string | null => {
  if (type === 'cpu') return null
  const d = backends.find((x) => x.deviceType === type)
  if (!d?.deviceUuid) throw new Error(`no device of type ${type}`)
  return d.deviceUuid
}
interface Joules { t: number; cpu: number; gpu: number | null }
const METER = 'out/bench/energy.exe'
if (a.energy && !existsSync(METER)) throw new Error('build bench/energy.c first')
const joules = (): Joules => JSON.parse(execFileSync(METER, { encoding: 'utf8' })) as Joules
const watts = (x: Joules, y: Joules): { cpu: number; gpu: number } => ({ cpu: (y.cpu - x.cpu) / (y.t - x.t), gpu: ((y.gpu ?? 0) - (x.gpu ?? 0)) / (y.t - x.t) })
const quiet = async (): Promise<ReturnType<typeof watts>> => {
  const x = joules()
  await new Promise((r) => setTimeout(r, 6000))
  return watts(x, joules())
}
const path = (id: string | null): string | null => (id ? resolve(join(a.models!, model(id).file)) : null)
const events: { at: number; e: EngineEvent }[] = []
let t0 = 0
let peakRss = 0
let done!: () => void
const finished = new Promise<void>((r) => (done = r))
const engine = new (a.batch ? BatchEngine : Engine)(
  (e) => {
    if (e.type === 'state' || e.type === 'notice') console.error(JSON.stringify(e))
    if (e.type !== 'voice') events.push({ at: performance.now() - t0, e })
    peakRss = Math.max(peakRss, process.memoryUsage().rss)
  }
)
// The recorder writes the file that the engine follows, exactly as in the application.
const audio = { kind: 'file', path: resolve(a.wav!), speed: a.batch ? 1e6 : Number(a.speed) } as const
const wavPath = resolve(a.out! + '.wav')
rmSync(wavPath, { force: true })
if (a.batch) {
  // The file is complete from the start; --seconds limits the amount of audio used.
  const all = readFileSync(resolve(a.wav!))
  writeFileSync(wavPath, Number(a.seconds) ? all.subarray(0, 44 + Number(a.seconds) * 32000) : all)
}
const helperPath = resolve('resources/bin/lecturiend-helper.exe')
const recorder = new Recorder(helperPath, audio, (e) => e.type === 'ended' && done())
await recorder.open(wavPath)
const loadStart = performance.now()
await engine.start({
  helperPath,
  llamaServerPath: resolve(a.llama!),
  models: {
    vad: path(tier.models.vad)!,
    stream: path(tier.models.stream)!,
    refine: a.norefine ? null : a.refine ? resolve(join(a.models!, a.refine)) : path(tier.models.refine),
    wording: a.wording ? resolve(join(a.models!, a.wording)) : null,
    mt: a.nomt ? null : path(tier.models.mt),
    diar: a.nospeakers ? null : path('diar'),
    voice: path('voice')
  },
  devices: { stream: at(place[0]), refine: at(place[1]), mt: at(place[2]) },
  srcLang: a.src!,
  tgtLang: a.tgt!,
  terms: a.terms ? a.terms.split('|').map((x) => ({ src: x.split('=')[0], tgt: x.split('=')[1] ?? '' })) : [],
  liveTranslation: tier.liveTranslation && !a.nolive,
  translateLater: a.later!,
  eco: a.eco!,
  batch: a.batch!,
  wavPath,
  startOffsetMs: 0,
  firstSegmentId: 1,
  unfinished: [],
  voices: []
})
const loadMs = performance.now() - loadStart
const before = a.energy ? await quiet() : null
const e0 = a.energy ? joules() : null
const cpu0 = process.cpuUsage()
t0 = performance.now()
if (!a.batch) recorder.resume()
if (!a.batch) await Promise.race([finished, ...(Number(a.seconds) ? [new Promise((r) => setTimeout(r, Number(a.seconds) * 1000))] : [])])
await recorder.close()
await engine.finish()
const work = engine.work
const took = (performance.now() - t0) / 1000
const e1 = a.energy ? joules() : null
const cpu1 = process.cpuUsage(cpu0)
const after = a.energy ? await quiet() : null
const energy = before && after && e0 && e1
  ? { before, after, run: watts(e0, e1), seconds: e1.t - e0.t, engineCores: (cpu1.user + cpu1.system) / 1e6 / (e1.t - e0.t) }
  : null
rmSync(wavPath, { force: true })
writeFileSync(a.out!, JSON.stringify({ args: a, devices: place, loadMs, peakRss, energy, work, events }))
console.error(`took ${took.toFixed(1)} s, load ${loadMs | 0} ms, events ${events.length}, rss ${(peakRss / 1e6) | 0} MB`)
if (energy) {
  // A GPU needs time to settle after model loading, so the lower of the two intervals counts as idle.
  const above = (k: 'cpu' | 'gpu'): number => energy.run[k] - Math.min(energy.before[k], energy.after[k])
  const extra = (k: 'cpu' | 'gpu'): string => above(k).toFixed(1)
  const span = (k: 'cpu' | 'gpu'): string => `${energy.before[k].toFixed(1)}..${energy.after[k].toFixed(1)}`
  console.error(`extra W  processor ${extra('cpu')} (idle ${span('cpu')})  card ${extra('gpu')} (idle ${span('gpu')})  engine ${energy.engineCores.toFixed(2)} cores`)
  const audioS = Math.max(...events.map(({ e }) => (e.type === 'progress' ? e.endMs : 0))) / 1000
  console.error(`extra energy per hour of audio: ${(((above('cpu') + above('gpu')) * energy.seconds) / audioS).toFixed(1)} Wh`)
}
const audioMs = Math.max(...events.map(({ e }) => (e.type === 'progress' ? e.endMs : 0)))
console.error(`work     refinement heard ${((work.refine.audioMs ?? 0) / audioMs).toFixed(2)} s and ran ${((work.refine.ms ?? 0) / audioMs).toFixed(3)} s, translation ran ${((work.translate.ms ?? 0) / audioMs).toFixed(3)} s in ${(((work.translate.calls ?? 0) * 60000) / audioMs).toFixed(0)} calls a minute, ${work.translate.reused} finals reused   (per second of audio)`)
if (work.judge.calls) console.error(`judge    heard ${((work.judge.audioMs ?? 0) / audioMs).toFixed(2)} s and ran ${((work.judge.ms ?? 0) / audioMs).toFixed(3)} s   (per second of audio)`)
const mt = work.translate
console.error(`pieces   read ${mt.read} written ${mt.written} in ${mt.steps} steps, checked ${mt.checked}, accepted ${mt.accepted}`)
process.exit(0)
