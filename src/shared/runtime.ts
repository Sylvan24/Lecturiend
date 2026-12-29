import { TIERS } from './catalog'
import { supports } from './cards'
import type { CudaDriver } from './cuda'
import type { Backend, HardwareInfo, Threads, TierId } from './types'

/** Processor, memory, power supply and drivers as reported by `lecturiend-helper system`. Unknown values are missing. */
export interface SystemInfo {
  vendor?: string
  brand?: string
  family?: number
  model?: number
  stepping?: number
  /** Instruction sets that the processor and Windows support. */
  instructions?: string[]
  /** Physical cores. A higher `kind` is faster; `l2` and `l3` are equal for cores that share this cache. */
  cores?: { kind: number; threads: number; usable: number; l2: number; l3: number }[]
  packages?: number
  numaNodes?: number
  caches?: { level: number; kib: number; threads: number }[]
  memory?: { total: number; free: number; type?: string; mts?: number; modules?: number }
  power?: { source: 'mains' | 'battery' | 'unknown'; mode?: string }
  portable?: boolean
  graphics?: { name: string; driver?: string }[]
}

/** Memory bandwidth in GB/s by number of threads. */
export type Bandwidth = Record<string, number>

export interface Topology {
  /** Usable physical cores of the fastest kind, and all slower ones. */
  fast: number
  slow: number
  /** Several threads share one core. */
  smt: boolean
}

/** Usable physical cores. Without a description, half of the logical processors are assumed to be physical cores. */
export function topologyOf(s: SystemInfo | null, logical: number): Topology {
  const cores = s?.cores?.filter((c) => c.usable > 0) ?? []
  if (!cores.length) return { fast: Math.max(1, Math.ceil(logical / 2)), slow: 0, smt: logical > 1 }
  const best = Math.max(...cores.map((c) => c.kind))
  const fast = cores.filter((c) => c.kind === best).length
  return { fast, slow: cores.length - fast, smt: cores.some((c) => c.threads > 1) }
}

/** Cores with a third-level cache in common, such as a core complex of an AMD processor. */
export function cacheGroups(s: SystemInfo | null): number[] {
  const groups = new Map<number, number>()
  for (const c of s?.cores ?? []) if (c.usable > 0 && c.l3) groups.set(c.l3, (groups.get(c.l3) ?? 0) + 1)
  return [...groups.values()].sort((a, b) => b - a)
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/**
 * More threads than this per model are not useful: the package reaches its power limit, memory bandwidth is exhausted, and
 * the delay of live recognition rises. Files were not transcribed faster with seven or eight threads either.
 */
const MAX = 5
/** Share of the maximum bandwidth from which further threads are not worth their energy. */
const SATURATED = 0.9

/** Smallest number of threads that uses the memory bandwidth almost completely, or null without a measurement. */
export function saturation(b: Bandwidth | null): number | null {
  const all = Object.entries(b ?? {}).map(([n, v]) => [Number(n), v]).sort((x, y) => x[0] - y[0])
  if (all.length < 2) return null
  const best = Math.max(...all.map(([, v]) => v))
  return all.find(([, v]) => v >= best * SATURATED)![0]
}

/**
 * Distributes the processor among the models.
 *
 * During a lecture, live recognition, the second pass and the translation often run at the same time, and each of them waits
 * for its slowest thread. Together they may therefore use slightly more threads than there are cores, but not each of them
 * all cores. Values between the measured topologies are interpolated; see docs/ARCHITECTURE.md.
 */
export function threadBudget(t: Topology, b: Bandwidth | null): Threads {
  const all = t.fast + t.slow
  // Efficiency cores complete about 0.7 times as much as performance cores, and the slowest thread decides.
  const cores = t.fast + 0.7 * t.slow
  // With four cores, a third thread per model doubled the delay of complete captions. Fewer than two are never useful.
  const share = all <= 4 ? 2 : cores < 7 ? 3 : cores <= 11 ? 4 : MAX
  const write = clamp(saturation(b) ?? share, 2, share)
  // Reading a prompt is limited by computing speed and lasts only a moment.
  const read = all <= 4 ? share : clamp(Math.round(cores * 0.75), share, MAX + 1)
  return { stream: share, refine: share, write, read, speakers: Math.min(2, share) }
}

/** The dedicated graphics card and how the models use it. The placement in a session also depends on the memory that is free then. */
export interface GraphicsProfile {
  name: string
  memoryMiB: number
  interfaces: Backend[]
  /** Interface for all models. With the same models, CUDA was faster and needed less energy than Vulkan or a division between both processors. */
  preferred: Backend
  /** Of NVIDIA cards, for example "8.9". */
  capability: string | null
  /** CUDA version of the driver, such as 13000. */
  driver: number | null
  tier: TierId
  /** Memory that has to be free for all models of this tier, live and for files. */
  liveMiB: number
  fileMiB: number
}

export function graphicsProfile(h: HardwareInfo, d: CudaDriver, cudaActive: boolean): GraphicsProfile | null {
  const card = h.gpus.find((g) => !g.integrated)
  if (!card) return null
  const { liveVramMiB, fileVramMiB } = TIERS[h.recommended]
  return {
    name: card.name,
    memoryMiB: Math.round(card.memoryTotal / 2 ** 20),
    interfaces: card.interfaces.map((i) => i.backend),
    preferred: cudaActive && supports(card, 'cuda') ? 'cuda' : card.interfaces[0].backend,
    capability: d.devices.find((c) => c.uuid === card.id)?.capability ?? null,
    driver: d.driver,
    tier: h.recommended,
    liveMiB: liveVramMiB,
    fileMiB: fileVramMiB
  }
}

export const PROFILE_FORMAT = 1

/** Runtime configuration of this computer. Contains no serial numbers, user names or other identifiers. */
export interface RuntimeProfile {
  format: number
  createdAt: string
  app: string
  engine: string
  /** Fixed properties from which the configuration was derived. A change makes it invalid. */
  basis: string
  /** Description without momentary values such as free memory. */
  system: SystemInfo
  topology: Topology
  cacheGroups: number[]
  bandwidth: Bandwidth | null
  /** Threads of the models on the processor. */
  threads: Threads
  /** Null without a dedicated card; missing until the cards have been examined. */
  graphics?: GraphicsProfile | null
  /** A session could not keep up with this configuration, so a cautious one is used. */
  unsuitable: boolean
}

/** Properties that require a new configuration when they change. Free memory, power source and load are not among them. */
export function basisOf(s: SystemInfo | null, logical: number, engine: string): string {
  return JSON.stringify([
    PROFILE_FORMAT, engine, logical, s?.vendor, s?.family, s?.model, s?.stepping, s?.instructions, s?.cores?.map((c) => [c.kind, c.threads, c.usable, c.l3]),
    s?.memory && [Math.round(s.memory.total / 2 ** 30), s.memory.mts], s?.graphics?.map((g) => [g.name, g.driver])
  ])
}

export function createProfile(s: SystemInfo | null, logical: number, versions: { app: string; engine: string }, bandwidth: Bandwidth | null, unsuitable = false): RuntimeProfile {
  const topology = topologyOf(s, logical)
  const { memory, power: _momentary, ...fixed } = s ?? {}
  const { free: _free, ...capacity } = memory ?? { total: 0, free: 0 }
  return {
    format: PROFILE_FORMAT,
    createdAt: new Date().toISOString(),
    ...versions,
    basis: basisOf(s, logical, versions.engine),
    system: { ...fixed, ...(memory && { memory: capacity as SystemInfo['memory'] }) },
    topology,
    cacheGroups: cacheGroups(s),
    bandwidth,
    threads: unsuitable ? { stream: 2, refine: 2, write: 2, read: 2, speakers: 1 } : threadBudget(topology, bandwidth),
    unsuitable
  }
}

const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 64
const isThreads = (v: unknown): v is Threads => {
  const t = v as Threads | null
  return typeof t === 'object' && t !== null && [t.stream, t.refine, t.write, t.read, t.speakers].every(count)
}

/** Accepts a stored configuration only if it is complete and was created for the present computer and engine. */
export function usableProfile(raw: unknown, basis: string): RuntimeProfile | null {
  const p = raw as RuntimeProfile | null
  if (typeof p !== 'object' || p === null || p.format !== PROFILE_FORMAT || p.basis !== basis) return null
  if (!isThreads(p.threads) || typeof p.system !== 'object' || !p.topology) return null
  if (p.bandwidth !== null && (typeof p.bandwidth !== 'object' || Object.values(p.bandwidth).some((v) => typeof v !== 'number' || !(v > 0)))) return null
  return p
}
