/**
 * End-to-end benchmark: plays a WAV file through the real engine and records every event.
 *
 * Usage: node bench/run.mjs --wav x.wav --tier quality --speed 1 --seconds 180 --out result.json
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { getAvailableBackendsAsync } from 'transcribe-cpp'
import { BatchEngine } from '../src/engine/batch'
import { Engine } from '../src/engine/engine'
import { Recorder } from '../src/engine/recorder'
import { model, TIERS } from '../src/shared/catalog'
import type { Backend, Device, EngineEvent, TierId } from '../src/shared/types'
import { evaluate, Meter, type Interval } from './meter'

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
    /** cuda, vulkan or cpu for all stages, or a list for streaming, refinement and translation, such as cpu,cuda,cuda. */
    device: { type: 'string', default: '' },
    /** ggml library with which the translator uses CUDA. The one for speech is given by GGML_BACKEND_PATH. */
    cuda: { type: 'string', default: '' },
    /** Threads for streaming, second pass, writing and reading, such as 4,4,4,6. */
    threads: { type: 'string', default: '' },
    /** Measures energy: idle intervals before loading and after the end are subtracted. */
    energy: { type: 'boolean', default: false }
  }
})
const tier = TIERS[a.tier as TierId]
const place = (a.device || (tier.gpu ? 'vulkan' : 'cpu')).split(',')
while (place.length < 3) place.push(place[0])
const backends = await getAvailableBackendsAsync()
const at = (kind: string): Device | null => {
  if (kind === 'cpu') return null
  const d = backends.find((x) => x.kind === kind && x.deviceType === 'gpu')
  if (!d?.deviceUuid) throw new Error(`no graphics card with ${kind}`)
  return { card: d.deviceUuid, backend: kind as Backend }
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
const even = Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 3)))
const [stream, refine, write, read] = a.threads ? a.threads.split(',').map(Number) : [even, even, even, even]
const threads = { stream, refine, write, read, speakers: Math.min(2, stream) }
const recorder = new Recorder(helperPath, audio, (e) => e.type === 'ended' && done())
await recorder.open(wavPath)
// Taken before the models are loaded: a card with loaded models requires more power even without any computation.
const meter = a.energy ? await Meter.open(helperPath, place.some((k) => k !== 'cpu')) : null
const before = await meter?.idle()
const loadStart = performance.now()
await engine.start({
  helperPath,
  threads,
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
  cuda: a.cuda ? { speech: process.env.GGML_BACKEND_PATH ?? '', llama: resolve(a.cuda) } : null,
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
const m0 = meter?.mark()
t0 = performance.now()
if (!a.batch) recorder.resume()
if (!a.batch) await Promise.race([finished, ...(Number(a.seconds) ? [new Promise((r) => setTimeout(r, Number(a.seconds) * 1000))] : [])])
await recorder.close()
await engine.finish()
const work = engine.work
const took = (performance.now() - t0) / 1000
const m1 = meter?.mark()
// The clock rates of a card fall several seconds after its last work.
const after = await meter?.idle(4000, place.some((k) => k !== 'cpu') ? 8000 : 2000)
const energy = before && after ? evaluate(before, meter!.between(m0!, m1!), after) : null
meter?.close()
rmSync(wavPath, { force: true })
writeFileSync(a.out!, JSON.stringify({ args: a, devices: place, loadMs, peakRss, energy, work, courses: engine.courses, events }))
console.error(`took ${took.toFixed(1)} s, load ${loadMs | 0} ms, events ${events.length}, rss ${(peakRss / 1e6) | 0} MB`)
const audioMs = Math.max(...events.map(({ e }) => (e.type === 'progress' ? e.endMs : 0)))
console.error(`work     refinement heard ${((work.refine.audioMs ?? 0) / audioMs).toFixed(2)} s and ran ${((work.refine.ms ?? 0) / audioMs).toFixed(3)} s, translation ran ${((work.translate.ms ?? 0) / audioMs).toFixed(3)} s in ${(((work.translate.calls ?? 0) * 60000) / audioMs).toFixed(0)} calls a minute   (per second of audio)`)
const { effort } = work
console.error(`cuts     ${Object.entries(effort.cuts).map(([k, v]) => `${k} ${v}`).join(', ')}`)
console.error(`ahead    ${effort.probes} searches found ${effort.probeHits} sentence ends; ${effort.early} second passes, ${effort.earlyUsed} used; ${effort.guesses} complete translations, ${effort.guessesUsed} used; ${effort.draftsCancelled} of ${effort.drafts} drafts cancelled (${effort.cancelledMs | 0} ms); discarded audio ${(effort.wastedMs / 1000) | 0} s`)
if (energy) {
  const show = (i: Interval): string => `${i.cpuW?.toFixed(1)} W, card ${i.gpuW?.toFixed(1) ?? '-'} W, own ${i.own.toFixed(2)} and other ${i.others.toFixed(2)} cores`
  console.error(`before   ${show(energy.before)}\nrun      ${show(energy.run)}\nafter    ${show(energy.after)}`)
  const wh = (((energy.extraCpuW ?? 0) + (energy.extraGpuW ?? 0)) * energy.run.seconds) / (audioMs / 1000)
  console.error(energy.invalid.length ? `energy   NOT COMPARABLE: ${energy.invalid.join('; ')}` : `energy   processor +${energy.extraCpuW?.toFixed(1)} W, card +${energy.extraGpuW?.toFixed(1)} W, ${wh.toFixed(1)} Wh per hour of audio`)
}
if (work.judge.calls) console.error(`judge    heard ${((work.judge.audioMs ?? 0) / audioMs).toFixed(2)} s and ran ${((work.judge.ms ?? 0) / audioMs).toFixed(3)} s   (per second of audio)`)
const mt = work.translate
console.error(`pieces   read ${mt.read} written ${mt.written} in ${mt.steps} steps, checked ${mt.checked}, accepted ${mt.accepted}`)
process.exit(0)
