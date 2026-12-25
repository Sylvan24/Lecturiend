import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'
import { getAvailableBackendsAsync } from 'transcribe-cpp'
import { recommendTier } from '../shared/catalog'
import type { HardwareInfo } from '../shared/types'
import { log } from './log'
import { bin } from './paths'

/**
 * Free memory of the best graphics adapter across all processes, in MiB; 0 if unknown. The value reported by Vulkan
 * ignores memory held by other programs.
 */
export async function freeVramMiB(): Promise<number> {
  const best = (await detectHardware()).gpus.find((g) => !g.integrated)
  if (!best) return 0
  try {
    const { stdout } = await promisify(execFile)(bin('bin', 'lecturiend-helper.exe'), ['gpus'], { windowsHide: true, encoding: 'utf8', timeout: 5000 })
    const cards = JSON.parse(stdout) as { name: string; total: number; used: number }[]
    const card = cards.find((c) => c.name === best.name)
    return card && card.used >= 0 ? Math.max(1, (card.total - card.used) / 1048576) : 0
  } catch {
    return 0
  }
}

let cached: Promise<HardwareInfo> | null = null

/** Enumerates GPUs through the library that also runs the models, so that displayed and used devices are identical. */
export function detectHardware(): Promise<HardwareInfo> {
  cached ??= (async () => {
    const devices = await getAvailableBackendsAsync().catch((e: Error) => {
      log('hardware', e)
      // Detection may fail during a driver update, so the result is not cached.
      cached = null
      return []
    })
    const gpus = devices
      .filter((d) => d.deviceType === 'gpu' || d.deviceType === 'igpu')
      .map((d) => ({
        name: d.description,
        device: d.name,
        uuid: d.deviceUuid,
        memoryTotal: d.memoryTotal,
        memoryFree: d.memoryFree,
        integrated: d.deviceType === 'igpu'
      }))
      .sort((a, b) => Number(a.integrated) - Number(b.integrated) || b.memoryTotal - a.memoryTotal)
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
