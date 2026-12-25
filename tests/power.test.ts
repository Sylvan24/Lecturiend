import { afterEach, describe, expect, it, vi } from 'vitest'
import { PowerMeter, type PowerSample } from '../src/shared/power'

/** Generates counter values from the power of each component. */
function source(meter: PowerMeter, o: { gpu?: boolean; cpu?: boolean } = {}): (seconds: number, cpuW: number, gpuW: number, stepMs?: number) => void {
  let [t, cpu, gpu] = [1000, 5e5, 9e5]
  const put = (): void => meter.add({ t, cpu: o.cpu === false ? null : cpu, gpu: o.gpu === false ? null : gpu, gpuW: null, battery: null } satisfies PowerSample, 1000)
  put()
  return (seconds, cpuW, gpuW, stepMs = 1000) => {
    for (let i = 0; i < (seconds * 1000) / stepMs; i++) {
      t += stepMs
      cpu += (cpuW * stepMs) / 1000
      gpu += (gpuW * stepMs) / 1000
      put()
    }
  }
}

afterEach(() => void vi.useRealTimers())

describe('power meter', () => {
  it('estimates the increase over the idle state and its energy', () => {
    const m = new PowerMeter()
    const run = source(m)
    run(20, 10, 15)
    m.begin()
    run(360, 25, 40)
    const r = m.reading
    expect([r.cpuW, r.gpuW, r.baselineW, r.extraW, r.sessionW]).toEqual([25, 40, 25, 40, 40])
    // 40 W for 0.1 h
    expect(r.sessionWh).toBeCloseTo(4, 5)
  })
  it('does not attribute the total power to the application without a baseline', () => {
    const m = new PowerMeter()
    const run = source(m)
    m.begin()
    run(30, 25, 40)
    expect(m.reading).toMatchObject({ state: 'ready', cpuW: 25, gpuW: 40, baselineW: null, extraW: null, sessionW: null, sessionWh: null })
  })
  it('never reports zero for a missing value', () => {
    const m = new PowerMeter()
    expect(m.reading).toMatchObject({ state: 'measuring', cpuW: null, gpuW: null })
    source(m, { cpu: false, gpu: false })(10, 0, 0)
    expect(m.reading).toMatchObject({ state: 'unsupported', cpuW: null, gpuW: null, extraW: null })
    const n = new PowerMeter()
    const run = source(n, { gpu: false })
    run(20, 10, 0)
    n.begin()
    run(20, 30, 0)
    expect(n.reading).toMatchObject({ state: 'ready', cpuW: 30, gpuW: null, extraW: 20 })
  })
  it('discards sleep, counter resets and pauses', () => {
    const m = new PowerMeter()
    const run = source(m)
    run(20, 10, 10)
    m.begin()
    run(3600, 20, 20)
    const before = m.reading.sessionWh!
    run(28_800, 300, 300, 28_800_000) // one interval of eight hours: the computer was asleep
    expect(m.reading.sessionWh).toBe(before)
    m.add({ t: 1e12, cpu: 0, gpu: 0, gpuW: null, battery: null }, 1000) // the driver was restarted
    m.reset()
    m.pause(true)
    const again = source(m)
    again(600, 12, 12)
    expect(m.reading.sessionWh).toBe(before)
    m.pause(false)
    again(3600, 20, 20)
    expect(m.reading.sessionWh).toBeCloseTo(before * 2, 1)
  })
  it('counts a sleeping graphics card as zero before the session', () => {
    const m = new PowerMeter(true)
    let [t, cpu, gpu] = [0, 0, 0]
    const add = (withGpu: boolean): void => m.add({ t: (t += 1000), cpu: (cpu += 10), gpu: withGpu ? (gpu += 30) : null, gpuW: null, battery: null }, 1000)
    for (let i = 0; i < 20; i++) add(false)
    m.begin()
    for (let i = 0; i < 20; i++) add(true)
    expect(m.reading).toMatchObject({ baselineW: 10, extraW: 30 })
  })
  it('does not use idle samples from long ago as the baseline', () => {
    vi.useFakeTimers({ now: 0 })
    const m = new PowerMeter()
    const run = source(m)
    run(20, 10, 10)
    expect(m.needsBaseline).toBe(false)
    vi.setSystemTime(11 * 60_000)
    expect(m.needsBaseline).toBe(true)
    m.begin()
    run(20, 30, 30)
    expect(m.reading).toMatchObject({ baselineW: null, extraW: null })
  })
  it('limits a decrease of the background load to zero', () => {
    const m = new PowerMeter()
    const run = source(m)
    run(20, 40, 40)
    m.begin()
    run(20, 20, 20)
    expect(m.reading).toMatchObject({ extraW: 0, sessionW: 0, sessionWh: 0 })
  })
})
