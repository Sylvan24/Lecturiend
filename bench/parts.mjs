/**
 * Measures energy and time of one recognition model on one device at maximum speed.
 *
 * Usage: node bench/parts.mjs --model x.gguf --device cpu|gpu|igpu --threads 4 --right 6 --wav x.wav --seconds 30
 *
 * With --pace, audio arrives in real time, as during a lecture. Prints the additional joules per second of audio above
 * the idle interval measured immediately before. Requires out/bench/energy.exe, see bench/energy.c.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { getAvailableBackendsAsync, initialize, TranscribeModel } from 'transcribe-cpp'

const { values: a } = parseArgs({
  options: {
    model: { type: 'string' }, device: { type: 'string', default: 'cpu' }, threads: { type: 'string', default: '0' },
    right: { type: 'string', default: '6' }, wav: { type: 'string' }, seconds: { type: 'string', default: '30' },
    block: { type: 'string', default: '0' }, pace: { type: 'boolean', default: false }, idle: { type: 'string', default: '4' },
    offline: { type: 'boolean', default: false }, text: { type: 'boolean', default: false }
  }
})
const read = () => JSON.parse(execFileSync('out/bench/energy.exe', { encoding: 'utf8' }))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await initialize()
const device = (await getAvailableBackendsAsync()).find((d) => d.deviceType === a.device)
if (!device) throw new Error('no device ' + a.device)
const b = readFileSync(a.wav)
const at = b.indexOf('data', 12, 'latin1') + 8
const n = Math.min((b.length - at) >> 1, Number(a.seconds) * 16000)
const pcm = new Float32Array(n)
for (let i = 0; i < n; i++) pcm[i] = b.readInt16LE(at + i * 2) / 32768

const model = await TranscribeModel.load(a.model, { device })
const s = model.createSession({ nThreads: Number(a.threads) })
const right = Number(a.right)
const step = Number(a.block) ? Number(a.block) * 16 : (right + 1) * 1280
const pass = async (audio, pace) => {
  if (a.offline) {
    let out = ''
    for (let i = 0; i < audio.length; i += 160000) out += ' ' + (await s.run(audio.slice(i, i + 160000), { timestamps: 'none' })).text
    return out
  }
  const st = await s.stream({ language: 'en-US', timestamps: 'token', family: { kind: 'parakeet', attContextRight: right } })
  const t0 = performance.now()
  for (let i = 0; i < audio.length; i += step) {
    if (pace) await sleep(Math.max(0, (i + step) / 16 - (performance.now() - t0)))
    await st.feed(audio.slice(i, i + step))
  }
  await st.finalize()
  const t = st.snapshot.text
  st.reset()
  return t
}
await pass(pcm.slice(0, 32000), false)
const i0 = read(); await sleep(Number(a.idle) * 1000); const i1 = read()
const c0 = process.cpuUsage()
const r0 = read()
const text = await pass(pcm, a.pace)
const r1 = read()
const cpu = process.cpuUsage(c0)
const audio = n / 16000
const wall = r1.t - r0.t
const extra = (k) => (r0[k] === null ? 0 : (r1[k] - r0[k] - ((i1[k] - i0[k]) / (i1.t - i0.t)) * wall) / audio)
console.log(
  `${a.device.padEnd(5)} t${a.threads.padEnd(3)} ${a.offline ? 'offline' : 'right ' + a.right}${a.pace ? ' paced' : ''}`.padEnd(28),
  `x${(audio / wall).toFixed(1)}`.padEnd(7), `cpu ${((cpu.user + cpu.system) / 1e6 / audio).toFixed(2)} core`,
  ` extra J/s: processor ${extra('cpu').toFixed(2)}  card ${extra('gpu').toFixed(2)}`,
  ` idle W ${((i1.cpu - i0.cpu) / (i1.t - i0.t)).toFixed(1)}/${i1.gpu === null ? '-' : ((i1.gpu - i0.gpu) / (i1.t - i0.t)).toFixed(1)}`
)
if (a.text) console.log(text)
process.exit(0)
