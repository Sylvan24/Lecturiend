import type { EngineCommand, EngineEvent } from '../shared/types'
import { BatchEngine } from './batch'
import { Engine } from './engine'

/** Entry point of the engine utility process. One process serves one session. */
const port = process.parentPort
const send = (e: EngineEvent): void => port.postMessage(e)
let engine: Engine

process.on('unhandledRejection', (e) => send({ type: 'notice', code: 'engine-crash', detail: String(e) }))

port.on('message', ({ data }: { data: EngineCommand }) => {
  switch (data.type) {
    case 'start':
      engine = data.config.batch ? new BatchEngine(send) : new Engine(send)
      void engine.start(data.config)
      break
    case 'settle':
      engine.settle()
      break
    case 'set-terms':
      engine.setTerms(data.terms)
      break
    case 'set-eco':
      engine.setEco(data.eco)
      break
    case 'finish':
      void engine.finish().finally(() => setTimeout(() => process.exit(0), 50))
      break
  }
})
