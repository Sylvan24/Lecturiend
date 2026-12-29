import { execFile } from 'node:child_process'
import { utilityProcess } from 'electron'
import os from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { freeMiB, type Adapter } from '../shared/adapter'
import { cardsOf, type ListedDevice } from '../shared/cards'
import { recommendTier } from '../shared/catalog'
import type { GpuInfo, HardwareInfo } from '../shared/types'
import type { ProbeResult } from '../probe'
import { log } from './log'
import { bin } from './paths'

/** The graphics card on which the models run. Integrated graphics share slow system memory and are not used. */
export const cardOf = (hw: HardwareInfo): GpuInfo | null => hw.gpus.find((g) => !g.integrated) ?? null

/**
 * Free memory of the graphics card across all processes, in MiB, or null if it cannot be determined. The value reported
 * by Vulkan ignores memory held by other programs.
 */
export async function freeVramMiB(card: GpuInfo | null): Promise<number | null> {
  if (!card) return null
  try {
    const { stdout } = await promisify(execFile)(bin('bin', 'lecturiend-helper.exe'), ['gpus'], { windowsHide: true, encoding: 'utf8', timeout: 5000 })
    const free = freeMiB(JSON.parse(stdout) as Adapter[], card)
    if (free === null) log('hardware', 'free graphics memory unknown')
    return free
  } catch (e) {
    log('hardware', e)
    return null
  }
}

const PROBE_MS = 20_000

export interface Probe {
  /** Speech library, or undefined for the copy of the package during development. */
  library: string | undefined
  /** Additional ggml library for CUDA. */
  cuda?: string
  /** Model for a computation on a device of this kind. */
  model?: string
  kind?: 'cpu' | 'cuda'
}

/** Loads a speech library in a separate process and returns its devices. */
export function probeLibrary({ library, cuda, model, kind }: Probe): Promise<ListedDevice[]> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...(library && { TRANSCRIBE_LIBRARY: library }), ...(cuda && { GGML_BACKEND_PATH: cuda }) }
    const proc = utilityProcess.fork(join(import.meta.dirname, 'probe.js'), model ? [model, kind ?? 'cpu'] : [], { serviceName: 'Lecturiend Hardware Detection', env, stdio: 'ignore' })
    const timer = setTimeout(() => {
      reject(new Error('hardware detection timed out'))
      proc.kill()
    }, PROBE_MS)
    proc.once('message', (r: ProbeResult) => (r.ok ? resolve(r.devices) : reject(new Error(r.error))))
    proc.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`hardware detection ended with exit code ${code}`))
    })
  })
}

let cached: Promise<HardwareInfo> | null = null

interface Libraries {
  speech: string | undefined
  cuda: string | null
}
/** Libraries that will also run the models. Set by the main process, because they can change while it is running. */
let libraries: () => Promise<Libraries> = async () => ({ speech: process.env.TRANSCRIBE_LIBRARY, cuda: null })
/** Called if the graphics cards cannot be examined with the CUDA library. */
let cudaFailed = (): void => {}

export function useLibraries(from: () => Promise<Libraries>, onCudaFailed: () => void): void {
  libraries = from
  cudaFailed = onCudaFailed
}

/** The libraries have changed. */
export function forgetHardware(): void {
  cached = null
}

/** Enumerates GPUs through the library that also runs the models, so that displayed and used devices are identical. */
export function detectHardware(): Promise<HardwareInfo> {
  cached ??= (async () => {
    const { speech, cuda } = await libraries()
    const withCuda = cuda ? await probeLibrary({ library: speech, cuda }).catch((e: Error) => log('hardware', e)) : undefined
    if (cuda && !withCuda) cudaFailed()
    const devices = withCuda ?? await probeLibrary({ library: speech }).catch((e: Error) => {
      log('hardware', e)
      // Detection may fail during a driver update, so the result is not cached.
      cached = null
      return []
    })
    const gpus = cardsOf(devices)
    const best = gpus.find((g) => !g.integrated)
    return {
      native: devices.length > 0,
      cpu: os.cpus()[0]?.model.trim() ?? 'CPU',
      cores: os.cpus().length,
      ramTotal: os.totalmem(),
      gpus,
      recommended: recommendTier(best ? best.memoryTotal / 1048576 : 0)
    }
  })()
  return cached
}
