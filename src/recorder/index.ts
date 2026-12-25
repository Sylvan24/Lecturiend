import { Recorder } from '../engine/recorder'
import type { AudioConfig } from '../shared/types'

export type RecorderCommand =
  | { type: 'start'; helperPath: string; path: string; audio: AudioConfig; /** Time at which a previous recorder of this session failed, and the amount of audio it had received. */ failed: { at: number; heardMs: number } | null }
  | { type: 'pause' | 'resume' | 'stop' | 'suspend' | 'wake' }
  | { type: 'set-audio'; audio: AudioConfig }

/**
 * Entry point of the recorder process. Commands are executed strictly in sequence, regardless of how long file
 * operations take.
 */
const port = process.parentPort
let recorder: Recorder | null = null
let paused = false
let done: Promise<void> = Promise.resolve()

const leave = (code: number): void => void setTimeout(() => process.exit(code), 50)

async function obey(c: RecorderCommand): Promise<void> {
  if (c.type === 'start') {
    recorder = new Recorder(c.helperPath, c.audio, (e) => port.postMessage(e), c.failed)
    await recorder.open(c.path)
    if (!paused) recorder.begin()
  } else if (c.type === 'stop') {
    await recorder?.close()
    leave(0)
  } else if (c.type === 'set-audio') recorder?.setAudio(c.audio)
  else {
    paused = c.type === 'pause' || (paused && c.type !== 'resume')
    recorder?.[c.type]()
  }
}

port.on('message', ({ data }: { data: RecorderCommand }) => {
  // Updated synchronously, so that a pause command during startup is not overtaken.
  if (data.type === 'pause') paused = true
  done = done.then(() => obey(data)).catch((e: Error) => {
    port.postMessage({ type: 'notice', code: 'disk-write', detail: e.message })
    console.error(e)
    leave(2)
  })
})
