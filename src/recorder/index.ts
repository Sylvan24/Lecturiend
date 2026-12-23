import { Recorder } from '../engine/recorder'
import type { AudioConfig } from '../shared/types'

export type RecorderCommand =
  | { type: 'start'; helperPath: string; path: string; audio: AudioConfig }
  | { type: 'pause' | 'resume' | 'stop' }
  | { type: 'set-audio'; audio: AudioConfig }

/** Entry point of the recorder process. */
const port = process.parentPort
let recorder: Recorder | null = null

port.on('message', ({ data }: { data: RecorderCommand }) => {
  if (data.type === 'start') {
    recorder = new Recorder(data.helperPath, data.audio, (e) => port.postMessage(e))
    recorder.open(data.path).then(
      () => recorder?.resume(),
      (e: Error) => {
        port.postMessage({ type: 'notice', code: 'disk-write', detail: e.message })
        setTimeout(() => process.exit(2), 50)
      }
    )
  } else if (data.type === 'pause') recorder?.pause()
  else if (data.type === 'resume') recorder?.resume()
  else if (data.type === 'set-audio') recorder?.setAudio(data.audio)
  else void recorder?.close().finally(() => setTimeout(() => process.exit(0), 50))
})
