import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { ProfileManager, type ProfileOptions } from '../src/main/profile'
import { accelerationLabel, accelerationOf, instructionSet, type Placement } from '../src/shared/acceleration'
import type { CudaDriver } from '../src/shared/cuda'
import type { GpuInfo, HardwareInfo } from '../src/shared/types'
import { basisOf, cacheGroups, createProfile, graphicsProfile, saturation, threadBudget, topologyOf, usableProfile, type SystemInfo } from '../src/shared/runtime'

type Core = NonNullable<SystemInfo['cores']>[number]
const cores = (n: number, c: Partial<Core> = {}): Core[] => Array.from({ length: n }, () => ({ kind: 0, threads: 1, usable: 1, l2: 1, l3: 1, ...c }))
const GB = 2 ** 30
/** Simulated computers. Only the first one was available for measurements. */
const hybrid: SystemInfo = { vendor: 'GenuineIntel', family: 6, model: 183, stepping: 1, instructions: ['AVX2', 'AVX-VNNI'], cores: [...cores(8, { kind: 1 }), ...cores(8)], memory: { total: 32 * GB, free: 9 * GB, mts: 4800 }, power: { source: 'mains' }, graphics: [{ name: 'Card', driver: '1.0' }] }
const ultrabook: SystemInfo = { cores: [...cores(2, { kind: 1, threads: 2, usable: 2 }), ...cores(8)] }
const ryzen: SystemInfo = { vendor: 'AuthenticAMD', cores: cores(8, { threads: 2, usable: 2 }) }
const twoDies: SystemInfo = { vendor: 'AuthenticAMD', cores: [...cores(8, { threads: 2, usable: 2, l3: 1 }), ...cores(8, { threads: 2, usable: 2, l3: 2 })] }
const old: SystemInfo = { cores: cores(4) }

describe('topology', () => {
  it('counts usable physical cores by kind', () => {
    expect(topologyOf(hybrid, 16)).toEqual({ fast: 8, slow: 8, smt: false })
    expect(topologyOf(ultrabook, 12)).toEqual({ fast: 2, slow: 8, smt: true })
    expect(topologyOf(ryzen, 16)).toEqual({ fast: 8, slow: 0, smt: true })
    // The application is restricted to some of the processors.
    expect(topologyOf({ cores: [...cores(3), ...cores(5, { usable: 0 })] }, 3)).toEqual({ fast: 3, slow: 0, smt: false })
    expect(cacheGroups(twoDies)).toEqual([8, 8])
  })
  it('remains usable without a description', () => {
    expect(topologyOf(null, 8)).toEqual({ fast: 4, slow: 0, smt: true })
    expect(topologyOf({}, 1)).toEqual({ fast: 1, slow: 0, smt: false })
  })
})

describe('thread budget', () => {
  const live = (s: SystemInfo | null, logical = 16): number[] => Object.values(threadBudget(topologyOf(s, logical), null))
  it('uses the values measured on simulated topologies', () => {
    expect(live(hybrid)).toEqual([5, 5, 5, 6, 2])
    expect(live(ryzen)).toEqual([4, 4, 4, 6, 2])
    expect(live(ultrabook)).toEqual([4, 4, 4, 6, 2])
    expect(live(old)).toEqual([2, 2, 2, 2, 2])
    expect(live({ cores: cores(6) })).toEqual([3, 3, 3, 5, 2])
  })
  it('depends on physical cores, not on their number of threads', () => {
    expect(live(ryzen)).toEqual(live({ cores: cores(8) }))
  })
  it('stays within the processor for every number of cores', () => {
    for (let n = 1; n <= 64; n++) {
      const t = threadBudget({ fast: n, slow: 0, smt: false }, { 1: 10, 2: 20, 3: 21 })
      for (const v of Object.values(t)) expect(v).toBeGreaterThanOrEqual(1)
      expect(Math.max(...Object.values(t))).toBeLessThanOrEqual(Math.max(2, n))
      expect(t.write).toBeLessThanOrEqual(t.stream)
    }
  })
  it('writes with fewer threads if they already use the whole memory bandwidth', () => {
    expect(saturation({ 1: 15, 2: 28, 3: 38, 4: 39, 5: 40 })).toBe(3)
    expect(saturation({ 1: 15 })).toBeNull()
    expect(threadBudget(topologyOf(ryzen, 16), { 1: 20, 2: 36, 3: 37, 4: 37 })).toMatchObject({ stream: 4, write: 2 })
  })
})

describe('stored configuration', () => {
  const root = mkdtempSync(join(tmpdir(), 'lecturiend-profile-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  let dir = ''
  let calls: string[] = []
  let system: SystemInfo | null
  let engine = '1.2.0'
  beforeEach(() => {
    dir = join(root, String(Math.random()))
    calls = []
    system = hybrid
    engine = '1.2.0'
  })
  const start = async (o: Partial<ProfileOptions> = {}): Promise<ProfileManager> => {
    const p = new ProfileManager({
      dir, app: '0.3.0', engine: () => engine, logical: () => 16, idle: () => true, log: () => {},
      helper: async ([command]) => {
        calls.push(command)
        if (command === 'bandwidth') return '{"1":15,"2":28,"3":40,"4":50,"5":56,"6":57}'
        if (!system) throw new Error('missing')
        return JSON.stringify(system)
      },
      ...o
    })
    await p.boot(Promise.resolve())
    p.stop()
    return p
  }
  const file = (): string => join(dir, 'runtime-profile.json')

  it('is created at the first start and read at the next ones', async () => {
    const first = (await start()).current
    expect(first).toMatchObject({ topology: { fast: 8, slow: 8 }, threads: { stream: 5 }, bandwidth: null })
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(first)
    expect((await start()).current).toEqual(first)
    // The first start never waits for a measurement.
    expect(calls).toEqual(['system', 'system'])
  })
  it('records the graphics card without its identification', async () => {
    const card: GpuInfo = { name: 'Card', id: 'GPU-1', pci: '01:00.0', memoryTotal: 8 * GB, memoryFree: GB, integrated: false, interfaces: [{ backend: 'cuda', device: 'CUDA0' }, { backend: 'vulkan', device: 'Vulkan0' }] }
    const h: HardwareInfo = { native: true, cpu: '', cores: 16, ramTotal: 0, gpus: [card], recommended: 'balanced' }
    const driver: CudaDriver = { driver: 13050, devices: [{ name: 'Card', uuid: 'GPU-1', pci: '01:00.0', capability: '8.9', memory: 8 * GB, integrated: false }] }
    expect(graphicsProfile({ ...h, gpus: [{ ...card, integrated: true }] }, driver, true)).toBeNull()
    expect(graphicsProfile({ ...h, gpus: [{ ...card, interfaces: card.interfaces.slice(1) }] }, driver, false)).toMatchObject({ preferred: 'vulkan', capability: '8.9' })
    const p = await start()
    await p.setGraphics(graphicsProfile(h, driver, true))
    expect(JSON.parse(readFileSync(file(), 'utf8')).graphics).toEqual({
      name: 'Card', memoryMiB: 8192, interfaces: ['cuda', 'vulkan'], preferred: 'cuda', capability: '8.9', driver: 13050, tier: 'balanced', liveMiB: 5600, fileMiB: 6400
    })
    expect(JSON.stringify(p.current)).not.toContain('GPU-1')
  })
  it('contains neither momentary values nor identifiers', async () => {
    const text = JSON.stringify((await start()).current)
    expect(text).not.toMatch(/free|source|serial|uuid|user/i)
  })
  it('keeps a measurement until the hardware, a driver or the engine changes', async () => {
    const measured = await (await start()).renew()
    expect(measured.bandwidth).toMatchObject({ 5: 56 })
    // Free memory and the power source change constantly.
    system = { ...hybrid, memory: { ...hybrid.memory!, free: 1 }, power: { source: 'battery' } }
    expect((await start()).current).toEqual(measured)
    for (const change of [() => (system = { ...hybrid, graphics: [{ name: 'Card', driver: '2.0' }] }), () => (system = { ...hybrid, cores: cores(8) }), () => (engine = '1.3.0')]) {
      await (await start()).renew()
      change()
      expect((await start()).current.bandwidth).toBeNull()
    }
  })
  it('is created again if the file is damaged or incomplete', async () => {
    const good = (await start()).current
    for (const bad of ['', '{', 'null', '[]', JSON.stringify({ ...good, threads: { stream: 0 } }), JSON.stringify({ ...good, threads: { ...good.threads, write: 9999 } }), JSON.stringify({ ...good, format: 99 }), JSON.stringify({ ...good, bandwidth: { 1: 'x' } })]) {
      writeFileSync(file(), bad)
      expect((await start()).current.threads).toEqual(good.threads)
      expect(JSON.parse(readFileSync(file(), 'utf8')).format).toBe(1)
    }
  })
  it('works without the description and without a writable folder', async () => {
    system = null
    expect((await start()).threads).toMatchObject({ stream: 4 })
    writeFileSync(join(root, 'blocked'), '')
    expect((await start({ dir: join(root, 'blocked') })).threads.stream).toBeGreaterThan(1)
  })
  it('becomes cautious after a lecture could not keep up, until the user renews it', async () => {
    const p = await start()
    await p.unsuitable()
    expect((await start()).threads).toMatchObject({ stream: 2, write: 2 })
    expect((await p.renew()).unsuitable).toBe(false)
    expect((await start()).threads.stream).toBe(5)
  })
  it('does not measure while the computer is busy', async () => {
    const p = await start({ idle: () => false })
    await p.renew()
    p.stop()
    expect(calls).not.toContain('bandwidth')
  })
  it('accepts only a configuration for this computer', () => {
    const p = createProfile(hybrid, 16, { app: '0.3.0', engine: '1.2.0' }, null)
    expect(usableProfile(p, basisOf(hybrid, 16, '1.2.0'))).toBe(p)
    expect(usableProfile(p, basisOf(ryzen, 16, '1.2.0'))).toBeNull()
  })
})

describe('hardware in use', () => {
  const place = (o: Partial<Placement> = {}): Placement => ({ stream: { card: null, threads: 5 }, refine: { card: null, threads: 5 }, translate: { card: null, threads: 5, reading: 6 }, speechPid: 1, translatePid: 2, ...o })
  const cpu = ['ggml-base.dll', 'ggml.dll', 'ggml-vulkan.dll', 'ggml-cpu-alderlake.dll']
  const own = { speech: ['ggml-cpu-alderlake.dll'], translate: ['ggml-cpu-alderlake.dll'] }
  it('names the processor library that is loaded, not the one that would be possible', () => {
    const a = accelerationOf('1.2.0', place(), { speech: cpu, translate: ['ggml-cpu-haswell.dll'] }, own)
    expect(a.models).toEqual([
      { role: 'stream', card: null, via: 'AVX-VNNI', kernels: true, threads: 5 },
      { role: 'refine', card: null, via: 'AVX-VNNI', kernels: true, threads: 5 },
      { role: 'translate', card: null, via: 'AVX2', kernels: false, threads: 5, reading: 6 }
    ])
    // Different instruction sets are not reduced to one of them.
    expect(accelerationLabel(a)).toBe('CPU')
    expect(accelerationLabel(accelerationOf('1.2.0', place(), { speech: cpu, translate: cpu }, own))).toBe('CPU · AVX-VNNI')
  })
  it('distinguishes the graphics card, mixed operation and unknown libraries', () => {
    const card = { card: 'RTX', threads: 2 }
    const all = accelerationOf('1.2.0', place({ stream: card, refine: card, translate: { ...card, reading: 2 } }), { speech: cpu, translate: cpu }, own)
    expect(all.models.every((m) => m.via === 'Vulkan' && !m.kernels)).toBe(true)
    expect(accelerationLabel(all)).toBe('GPU · Vulkan')
    expect(accelerationLabel(accelerationOf('1.2.0', place({ stream: card }), { speech: cpu, translate: cpu }, own))).toBe('CPU + Vulkan')
    // The library for CUDA may be loaded without being used, so the report of the model decides.
    const both = [...cpu, 'ggml-cuda.dll']
    const via = (stream: 'cuda' | 'vulkan', mt: 'cuda' | 'vulkan') =>
      accelerationOf('1.3.0', place({ stream: { ...card, via: stream }, refine: { ...card, via: stream }, translate: { ...card, via: mt, reading: 2 } }), { speech: both, translate: both }, own)
    expect(accelerationLabel(via('cuda', 'cuda'))).toBe('GPU · CUDA')
    expect(accelerationLabel(via('vulkan', 'vulkan'))).toBe('GPU · Vulkan')
    expect(accelerationLabel(via('vulkan', 'cuda'))).toBe('GPU · Vulkan + CUDA')
    expect(accelerationLabel(accelerationOf('1.3.0', place({ translate: { ...card, via: 'cuda', reading: 2 } }), { speech: both, translate: both }, own))).toBe('CPU + CUDA')
    // The process of llama-server is not examined.
    expect(accelerationOf('1.2.0', place(), { speech: cpu, translate: [] }, own).models[2].via).toBeNull()
    expect(instructionSet(['ggml-cpu-future.dll'])).toBeNull()
  })
})
