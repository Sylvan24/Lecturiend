/**
 * End-to-end benchmark: plays a WAV through the real engine and records every event.
 *   node bench/run.mjs --wav x.wav --tier quality --speed 1 --seconds 180 --out result.json
 */
import { rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { getAvailableBackendsAsync } from 'transcribe-cpp'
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
    norefine: { type: 'boolean', default: false },
    nomt: { type: 'boolean', default: false },
    nolive: { type: 'boolean', default: false },
    later: { type: 'boolean', default: false },
    eco: { type: 'boolean', default: false },
    nospeakers: { type: 'boolean', default: false }
  }
})
const tier = TIERS[a.tier as TierId]
const gpu = (await getAvailableBackendsAsync()).find((d) => d.deviceType === 'gpu')
const path = (id: string | null): string | null => (id ? resolve(join(a.models!, model(id).file)) : null)
const events: { at: number; e: EngineEvent }[] = []
let t0 = 0
let peakRss = 0
let done!: () => void
const finished = new Promise<void>((r) => (done = r))
const engine = new Engine(
  (e) => {
    if (e.type === 'state' || e.type === 'notice') console.error(JSON.stringify(e))
    if (e.type !== 'voice') events.push({ at: performance.now() - t0, e })
    peakRss = Math.max(peakRss, process.memoryUsage().rss)
  }
)
// The recorder writes the file that the engine follows, exactly as in the app.
const audio = { kind: 'file', path: resolve(a.wav!), speed: Number(a.speed) } as const
const wavPath = resolve(a.out! + '.wav')
rmSync(wavPath, { force: true })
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
    refine: a.norefine ? null : path(tier.models.refine),
    mt: a.nomt ? null : path(tier.models.mt),
    diar: a.nospeakers ? null : path('diar'),
    voice: path('voice')
  },
  gpuUuid: tier.gpu ? (gpu?.deviceUuid ?? null) : null,
  srcLang: a.src!,
  tgtLang: a.tgt!,
  terms: a.terms ? a.terms.split('|').map((x) => ({ src: x.split('=')[0], tgt: x.split('=')[1] ?? '' })) : [],
  liveTranslation: tier.liveTranslation && !a.nolive,
  translateLater: a.later!,
  eco: a.eco!,
  wavPath,
  startOffsetMs: 0,
  firstSegmentId: 1,
  unfinished: [],
  voices: []
})
const loadMs = performance.now() - loadStart
t0 = performance.now()
recorder.resume()
await Promise.race([finished, ...(Number(a.seconds) ? [new Promise((r) => setTimeout(r, Number(a.seconds) * 1000))] : [])])
await recorder.close()
await engine.finish()
rmSync(wavPath, { force: true })
writeFileSync(a.out!, JSON.stringify({ args: a, gpu: gpu?.description, loadMs, peakRss, events }))
console.error(`load ${loadMs | 0} ms, events ${events.length}, rss ${(peakRss / 1e6) | 0} MB`)
process.exit(0)
