import type { EngineCommand, EngineEvent } from '../shared/types'
import { Engine } from './engine'

/** Entry point of the engine utility process. One process serves one session. */
const port = process.parentPort
const send = (e: EngineEvent): void => port.postMessage(e)
const engine = new Engine(send)

process.on('unhandledRejection', (e) => send({ type: 'notice', code: 'engine-crash', detail: String(e) }))

port.on('message', ({ data }: { data: EngineCommand }) => {
  switch (data.type) {
    case 'start':
      void engine.start(data.config)
      break
    case 'pause':
      void engine.pause()
      break
    case 'resume':
      engine.resume()
      break
    case 'set-audio':
      engine.setAudio(data.audio)
      break
    case 'set-terms':
      engine.setTerms(data.terms)
      break
    case 'stop':
    case 'shutdown':
      void engine.stop().finally(() => setTimeout(() => process.exit(0), 50))
      break
  }
})
