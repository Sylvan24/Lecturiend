/**
 * Runs voice activity detection, streaming recognition and segmentation of the live engine in virtual time, so that
 * the position of every caption end and the audio needed to find it do not depend on the speed of the computer.
 *
 * Usage: node bench/run.mjs segments --wav x.wav --from 0 --seconds 900 --src en --out cuts.json [--device cpu] [--refine model.gguf]
 */
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { initialize } from 'transcribe-cpp'
import { findGpu, Refiner, StreamRecognizer, Vad } from '../src/engine/recognizer'
import { Engine } from '../src/engine/engine'
import { RecordingReader, toFloat } from '../src/engine/recording'
import type { Cut } from '../src/engine/segmenter'
import type { EngineStart } from '../src/shared/types'

const { values: a } = parseArgs({
  options: {
    wav: { type: 'string' }, from: { type: 'string', default: '0' }, seconds: { type: 'string', default: '900' }, src: { type: 'string', default: 'en' },
    out: { type: 'string' }, models: { type: 'string', default: '.dev/models' }, device: { type: 'string', default: 'cpu' },
    refine: { type: 'string', default: '' }, threads: { type: 'string', default: '5' }
  }
})
const START = Number(a.from) * 1000

class Replay extends Engine {
  readonly found: { text: string; reason: string; end: number; at: number; silence: number; word: number }[] = []
  /** Text before every pause and the length of the pause, to study which pauses end a sentence. */
  readonly pauses: { at: number; ms: number; text: string; from: number }[] = []

  protected override async listen(): Promise<void> {
    const before = this.settled
    await super.listen()
    if (!before && this.settled) {
      const p = this.segmenter.pending
      this.pauses.push({ at: START + this.nowMs - this.vad.silenceMs, ms: -1, text: this.segmenter.text, from: START + (p[0]?.t0 ?? this.nowMs) })
    } else if (before && !this.settled) this.pauses[this.pauses.length - 1].ms = START + this.nowMs - this.pauses[this.pauses.length - 1].at
  }

  async run(): Promise<void> {
    await initialize()
    const gpu = a.device === 'gpu' ? await findGpu('any') : null
    const threads = Number(a.threads)
    const m = (f: string): string => resolve(join(a.models!, f))
    this.cfg = { srcLang: a.src, tgtLang: 'zh', terms: [], models: {}, startOffsetMs: 0, eco: false, liveTranslation: false } as unknown as EngineStart
    ;[this.vad, this.asr] = await Promise.all([Vad.load(m('silero-vad-v6.2-F32.gguf')), StreamRecognizer.load(m('nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf'), null, a.src!, threads)])
    if (a.refine) this.refiner = await Refiner.load(m(a.refine), gpu ?? (await findGpu(null)), a.src!, threads)
    // The amount of optional work must not depend on the speed of the computer.
    Object.defineProperty(this, 'refineLoad', { get: () => 0.05, set: () => {} })
    this.reader = await RecordingReader.open(resolve(a.wav!), START)
    const end = START + Number(a.seconds) * 1000
    while (this.reader.posMs < end) {
      // The engine polls every 40 ms and the recorder delivers blocks of 10 to 20 ms.
      const pcm = await this.reader.next(40)
      if (!pcm.length) break
      const f = toFloat(pcm)
      this.history.push(f)
      await this.process(f)
      while (this.refining) await new Promise((r) => setTimeout(r, 1))
    }
    await this.closeSentence()
  }

  protected override finishSentence(cut: Cut, refined: string | null = null): void {
    super.finishSentence(cut, refined)
    this.found.push({ text: refined ?? cut.text, reason: cut.reason, end: START + cut.t1, at: START + this.nowMs, silence: this.vad.silenceMs, word: START + cut.lastT0 })
  }
}
const e = new Replay(() => {})
const began = performance.now()
const cpu = process.cpuUsage()
await e.run()
const c = process.cpuUsage(cpu)
writeFileSync(a.out!, JSON.stringify({ from: START, cuts: e.found, pauses: e.pauses, effort: e.work.effort, refine: e.work.refine }))
console.log(`${a.seconds} s in ${((performance.now() - began) / 1000).toFixed(1)} s, processor ${((c.user + c.system) / 1e6 / Number(a.seconds)).toFixed(3)} s per second of audio, ${e.found.length} captions`)
process.exit(0)
