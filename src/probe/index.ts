import { getAvailableBackendsAsync, TranscribeModel } from 'transcribe-cpp'
import type { ListedDevice } from '../shared/cards'

export type ProbeResult = { ok: true; devices: ListedDevice[] } | { ok: false; error: string }

/**
 * Short-lived process that loads the speech library, lists its devices and exits. A faulty graphics driver can crash
 * the process that loads it, which must not be the main process. The optional arguments are a model with which the
 * library performs a computation, and the kind of device on which it does so.
 */
async function probe(model: string | undefined, kind = 'cpu'): Promise<ProbeResult> {
  const all = await getAvailableBackendsAsync()
  if (model) {
    const device = all.find((d) => d.kind === kind)
    if (!device) throw new Error(`no device of the kind ${kind}`)
    const m = await TranscribeModel.load(model, { device })
    if (m.device.kind !== kind) throw new Error(`the model was placed on ${m.device.kind}`)
    const s = m.createVadSession({ nThreads: 1 })
    const { probs } = await s.streamFeed(new Float32Array(16_000))
    const bad = !probs.length || [...probs].some((p) => !(p >= 0 && p <= 1))
    m.dispose()
    if (bad) throw new Error('invalid result')
  }
  return {
    ok: true,
    devices: all.map((d) => ({ type: d.deviceType, kind: d.kind, name: d.name, description: d.description, pci: d.deviceId, uuid: d.deviceUuid, memoryTotal: d.memoryTotal, memoryFree: d.memoryFree }))
  }
}

void probe(process.argv[2], process.argv[3])
  .catch((e: Error): ProbeResult => ({ ok: false, error: e.message }))
  .then((r) => {
    process.parentPort.postMessage(r)
    setTimeout(() => process.exit(0), 20)
  })
