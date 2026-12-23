import os from 'node:os'
import { getAvailableBackendsAsync } from 'transcribe-cpp'
import { recommendTier } from '../shared/catalog'
import type { HardwareInfo } from '../shared/types'

/** Free memory of the best graphics card right now, in MiB; 0 if unknown. */
export async function freeVramMiB(): Promise<number> {
  const uuid = (await detectHardware()).gpus.find((g) => !g.integrated)?.uuid
  const now = await getAvailableBackendsAsync().catch(() => [])
  return (now.find((d) => d.deviceUuid === uuid && uuid)?.memoryFree ?? 0) / 1048576
}

let cached: Promise<HardwareInfo> | null = null

/** Enumerate GPUs through the same library that runs the models, so what we show is what we use. */
export function detectHardware(): Promise<HardwareInfo> {
  cached ??= (async () => {
    const devices = await getAvailableBackendsAsync().catch(() => [])
    const gpus = devices
      .filter((d) => d.deviceType === 'gpu' || d.deviceType === 'igpu')
      .map((d) => ({
        name: d.description,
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
