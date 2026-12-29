import { spawn, type ChildProcess } from 'node:child_process'
import type { PowerSample } from '../src/shared/power'

/** Largest difference of the idle power before and after a run, in watts, at which its energy may be compared. */
const DRIFT_W = 2
/** Largest difference in the activity of other programs, in cores, between the idle intervals and the run. */
const OTHERS_CORES = 0.15

export interface Interval {
  seconds: number
  cpuW: number | null
  gpuW: number | null
  /** Processor cores used by this benchmark with all its child processes, and by all other programs. */
  own: number
  others: number
}

export interface Energy {
  before: Interval
  run: Interval
  after: Interval
  /** Reasons why the additional power is not comparable. Empty for a valid measurement. */
  invalid: string[]
  /** Power above the mean of both idle intervals. Null if the measurement is invalid. */
  extraCpuW: number | null
  extraGpuW: number | null
}

/** Reads the energy counters once per second through the helper of the application. */
export class Meter {
  private readonly samples: PowerSample[] = []
  private constructor(private readonly child: ChildProcess) {}

  /** @param card also reads the graphics card, which would wake one that is switched off */
  static async open(helper: string, card: boolean): Promise<Meter> {
    const child = spawn(helper, ['energy', '1000'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    if (card) child.stdin!.write('g 1\n')
    const m = new Meter(child)
    let rest = ''
    child.stdout!.on('data', (d: Buffer) => {
      const lines = (rest + d.toString()).split('\n')
      rest = lines.pop()!
      for (const l of lines) {
        const v = JSON.parse(l) as PowerSample
        if (typeof v.t === 'number') m.samples.push(v)
      }
    })
    while (m.samples.length < 2) await new Promise((r) => setTimeout(r, 100))
    return m
  }

  /** Position for `between`: the number of samples so far. */
  mark(): number {
    return this.samples.length - 1
  }

  between(a: number, b: number): Interval {
    const x = this.samples[a]
    const y = this.samples[b]
    const seconds = (y.t - x.t) / 1000
    const rate = (k: 'cpu' | 'gpu' | 'busy' | 'own'): number | null => (typeof x[k] === 'number' && typeof y[k] === 'number' ? (y[k]! - x[k]!) / seconds : null)
    const own = rate('own') ?? 0
    return { seconds, cpuW: rate('cpu'), gpuW: rate('gpu'), own, others: (rate('busy') ?? 0) - own }
  }

  /** Measures an idle interval, which begins after work that is just ending. */
  async idle(ms = 4000, settle = 2000): Promise<Interval> {
    await new Promise((r) => setTimeout(r, settle))
    const a = this.mark()
    await new Promise((r) => setTimeout(r, ms))
    return this.between(a, this.mark())
  }

  close(): void {
    this.child.stdin?.end()
  }
}

/** Compares a run with the idle intervals around it. Values that depend on a changing background are withheld. */
export function evaluate(before: Interval, run: Interval, after: Interval): Energy {
  const invalid: string[] = []
  const mean = (k: 'cpuW' | 'gpuW'): number => ((before[k] ?? 0) + (after[k] ?? 0)) / 2
  for (const [k, name] of [['cpuW', 'processor'], ['gpuW', 'graphics card']] as const) {
    if (before[k] === null || after[k] === null || run[k] === null) continue
    const drift = Math.abs(before[k] - after[k])
    if (drift > DRIFT_W) invalid.push(`idle power of the ${name} changed by ${drift.toFixed(1)} W`)
    if (run[k] < mean(k) - DRIFT_W) invalid.push(`power of the ${name} below idle`)
  }
  const others = run.others - (before.others + after.others) / 2
  if (Math.abs(others) > OTHERS_CORES) invalid.push(`other programs used ${others > 0 ? '+' : ''}${others.toFixed(2)} cores compared to idle`)
  const extra = (k: 'cpuW' | 'gpuW'): number | null => (invalid.length || run[k] === null || before[k] === null ? null : run[k] - mean(k))
  return { before, run, after, invalid, extraCpuW: extra('cpuW'), extraGpuW: extra('gpuW') }
}
