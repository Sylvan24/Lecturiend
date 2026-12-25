import { getAvailableBackendsAsync, TranscribeModel } from 'transcribe-cpp'

/** Device of the speech library, reduced to the values the application uses. */
export interface ProbedDevice {
  type: string
  name: string
  description: string
  pci: string | null
  uuid: string | null
  memoryTotal: number
  memoryFree: number
}

export type ProbeResult = { ok: true; devices: ProbedDevice[] } | { ok: false; error: string }

/**
 * Short-lived process that loads the speech library, lists its devices and exits. A faulty graphics driver can crash
 * the process that loads it, which must not be the main process. The optional argument is a model with which the
 * library performs a computation.
 */
async function probe(model: string | undefined): Promise<ProbeResult> {
  const all = await getAvailableBackendsAsync()
  if (model) {
    const m = await TranscribeModel.load(model, { device: all.find((d) => d.deviceType === 'cpu') })
    const s = m.createVadSession({ nThreads: 1 })
    const { probs } = await s.streamFeed(new Float32Array(16_000))
    const bad = !probs.length || [...probs].some((p) => !(p >= 0 && p <= 1))
    m.dispose()
    if (bad) throw new Error('invalid result')
  }
  return {
    ok: true,
    devices: all.map((d) => ({ type: d.deviceType, name: d.name, description: d.description, pci: d.deviceId, uuid: d.deviceUuid, memoryTotal: d.memoryTotal, memoryFree: d.memoryFree }))
  }
}

void probe(process.argv[2])
  .catch((e: Error): ProbeResult => ({ ok: false, error: e.message }))
  .then((r) => {
    process.parentPort.postMessage(r)
    setTimeout(() => process.exit(0), 20)
  })
