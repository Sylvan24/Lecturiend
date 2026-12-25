import type { EngineCommand, EngineEvent } from '../shared/types'
import { BatchEngine, type Kept } from './batch'
import { Engine } from './engine'

/** Entry point of the engine utility process. One process serves a single live session or several files in sequence. */
const port = process.parentPort
const send = (e: EngineEvent): void => port.postMessage(e)
let engine: Engine
let kept: Kept | null = null

process.on('unhandledRejection', (e) => send({ type: 'notice', code: 'engine-crash', detail: String(e) }))

port.on('message', ({ data }: { data: EngineCommand }) => {
  switch (data.type) {
    case 'start':
      engine = data.config.batch ? new BatchEngine(send, kept) : new Engine(send)
      kept = null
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
      void engine
        .finish()
        .then(() => {
          kept = engine instanceof BatchEngine ? engine.kept : null
          if (kept) send({ type: 'kept' })
          else setTimeout(() => process.exit(0), 50)
        })
        // Exit code 0 signals a complete transcript. A non-zero code makes the main process start a successor that
        // resumes after the last caption.
        .catch((e) => {
          console.error(e)
          setTimeout(() => process.exit(1), 50)
        })
      break
  }
})
