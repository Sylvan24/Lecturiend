import { afterEach, describe, expect, it, vi } from 'vitest'
import { headline, PowerMeter, type PowerSample } from '../src/shared/power'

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
  it('uses the baseline of the last session if the next one follows shortly', () => {
    vi.useFakeTimers({ now: 0 })
    const m = new PowerMeter()
    const run = source(m)
    run(20, 10, 10)
    const minutes = (n: number): void => void vi.advanceTimersByTime(n * 60_000)
    m.begin()
    minutes(90)
    m.end()
    expect(m.needsBaseline).toBe(false)
    // The graphics card is still active, so these samples must not become the baseline.
    run(8, 20, 45)
    m.begin()
    run(20, 30, 30)
    expect(m.reading).toMatchObject({ baselineW: 20, extraW: 40, sessionW: 40 })
    m.end()
    // New idle samples replace it.
    minutes(1)
    run(10, 12, 12)
    m.begin()
    expect(m.reading.baselineW).toBe(24)
    m.end()
    // A long time after the session, it is outdated.
    minutes(11)
    expect(m.needsBaseline).toBe(true)
    m.begin()
    run(10, 30, 30)
    expect(m.reading).toMatchObject({ baselineW: null, extraW: null })
  })
  it('does not pass a baseline from session to session without limit', () => {
    vi.useFakeTimers({ now: 0 })
    const m = new PowerMeter()
    source(m)(20, 10, 10)
    for (let i = 0; i < 3; i++) {
      m.begin()
      expect(m.reading.baselineW).toBe(i < 2 ? 20 : null)
      vi.advanceTimersByTime(2 * 3_600_000)
      m.end()
    }
  })
  it('keeps separate baselines for mains and battery', () => {
    vi.useFakeTimers({ now: 0 })
    const m = new PowerMeter()
    const run = source(m)
    run(20, 10, 10)
    m.begin()
    run(20, 20, 20)
    m.switched()
    run(20, 8, 8)
    expect(m.reading).toMatchObject({ cpuW: 8, baselineW: null, extraW: null, sessionW: 20 })
    m.switched()
    run(20, 20, 20)
    expect(m.reading).toMatchObject({ baselineW: 20, extraW: 20, sessionW: 20 })
    m.switched()
    m.end()
    m.begin()
    expect(m.reading.baselineW).toBeNull()
  })
  it('does not use computations outside a session as idle power', () => {
    vi.useFakeTimers({ now: 0 })
    const m = new PowerMeter()
    const run = source(m)
    m.work(true)
    run(20, 50, 90)
    vi.advanceTimersByTime(20_000)
    m.work(false)
    run(10, 30, 40)
    vi.advanceTimersByTime(16_000)
    run(10, 10, 10)
    m.begin()
    expect(m.reading.baselineW).toBe(20)
  })
  it('has a baseline shortly after the start of the application', () => {
    vi.useFakeTimers({ now: 0 })
    const m = new PowerMeter()
    // Without an installed engine, the search for one ends at once.
    m.work(true)
    vi.advanceTimersByTime(50)
    m.work(false)
    source(m)(8, 10, 10)
    m.begin()
    expect(m.reading.baselineW).toBe(20)
  })
  it('deducts a considerably higher processor load of other programs', () => {
    const m = new PowerMeter()
    let [t, cpu, busy, own] = [0, 0, 0, 0]
    const run = (cpuW: number, others: number, mine: number): void => {
      for (let i = 0; i < 20; i++) m.add({ t: (t += 1000), cpu: (cpu += cpuW), gpu: null, gpuW: null, battery: null, busy: (busy += others + mine), own: (own += mine) }, 1000)
    }
    run(10, 1, 0)
    m.begin()
    // Ordinary fluctuation is ignored.
    run(30, 1.4, 1)
    expect(m.reading.extraW).toBeCloseTo(20)
    // Another program uses three further cores: one of four additional cores belongs to the application.
    run(50, 4.5, 1)
    expect(m.reading.extraW).toBeCloseTo(10)
    expect(m.reading.covers).toEqual(['cpu'])
  })
  it('names exactly what is displayed', () => {
    const label = (o: { cpu?: boolean; gpu?: boolean }, session = false): string => {
      const m = new PowerMeter()
      const run = source(m, o)
      run(20, 10, 10)
      if (session) m.begin()
      run(5, 20, 20)
      return headline(m.reading).label
    }
    expect([label({}), label({ gpu: false }), label({ cpu: false }), label({ cpu: false, gpu: false }), label({}, true)]).toEqual(['powerTotal', 'powerCpu', 'powerGpu', 'powerMeasuring', 'powerExtra'])
    const m = new PowerMeter()
    m.add({ t: 1, cpu: null, gpu: null, gpuW: null, battery: 9 }, 1000)
    expect(headline(m.reading)).toEqual({ label: 'powerBattery', watts: 9 })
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
