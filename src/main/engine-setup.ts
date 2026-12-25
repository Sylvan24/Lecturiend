import { app, net } from 'electron'
import { execFile } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import trusted from '../../engine-keys.json'
import supplied from '../../engine.json'
import { ENGINE_API, type EngineStatus } from '../shared/engine'
import { model, TIERS } from '../shared/catalog'
import { Translator } from '../engine/translator'
import { EngineManager, type Runtime } from './engines'
import { cardOf, detectHardware, freeVramMiB, probeLibrary } from './hardware'
import { log } from './log'
import { isInstalled, modelPath } from './models'
import { bin } from './paths'
import { getSettings } from './settings'

/** Release source and key of a local test server. Null unless the build was configured for tests of the update. */
declare const __ENGINE_TEST__: { key: string; releases: string; assets: string } | null
const test = __ENGINE_TEST__

const run = promisify(execFile)
const REPOSITORY = 'Sylvan24/Lecturiend'
export const RELEASES = test?.releases ?? `https://api.github.com/repos/${REPOSITORY}/releases`

/** Duration after which a test of the models is considered failed. */
const TEST_MS = 90_000
/** Memory for computations in addition to the size of the model file. */
const MODEL_FACTOR = 1.3

const speechFolder = app.isPackaged ? dirname(process.env.TRANSCRIBE_LIBRARY!) : join(app.getAppPath(), 'node_modules/@transcribe-cpp/win32-x64-cpu-vulkan')

/** Runs the programs of an engine. With `complete`, also a computation with each installed model type. */
async function testEngine(r: Runtime, complete: boolean): Promise<void> {
  const { stdout } = await run(join(r.llama, 'lecturiend-translate.exe'), ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 20_000 })
  const v = JSON.parse(stdout) as { engine: string; api: number }
  if (v.engine !== r.version || v.api !== ENGINE_API) throw new Error(`the translation program reports version ${v.engine}, interface ${v.api}`)
  await run(join(r.llama, 'llama-server.exe'), ['--version'], { windowsHide: true, timeout: 20_000 })
  const { dataDir, tier } = getSettings()
  const models = join(dataDir, 'models')
  const has = (id: string): boolean => isInstalled(models, model(id))
  const vad = complete && has('vad') ? modelPath(models, 'vad') : undefined
  if (!(await probeLibrary(r.speech, vad)).length) throw new Error('the speech library found no device')
  const mt = complete ? ['mt-s', 'mt-m', 'mt-l'].find(has) : undefined
  if (!mt) return
  const path = modelPath(models, mt)
  const card = tier === 'auto' || TIERS[tier].gpu ? cardOf(await detectHardware()) : null
  // Without sufficient free memory, a failure on the graphics card would not be caused by the engine.
  const fits = card !== null && ((await freeVramMiB()) ?? 0) * 1048576 > statSync(path).size * MODEL_FACTOR
  const translator = new Translator({
    helperPath: bin('bin', 'lecturiend-helper.exe'),
    serverPath: join(r.llama, 'llama-server.exe'),
    modelPath: path,
    device: fits ? card.device : null,
    threads: Math.max(2, Math.floor(os.availableParallelism() / 3)),
    srcLang: 'en',
    tgtLang: 'zh',
    strict: true,
    onRestart: () => {},
    onFatal: () => {}
  })
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('the translation test timed out')), TEST_MS)))
  try {
    const answer = translator.start().then(() => translator.translate({ text: 'The weather is nice today.', background: '', terms: [] }))
    if (!/\p{Script=Han}{2}/u.test(await Promise.race([answer, late]))) throw new Error('the translation test returned an invalid result')
  } finally {
    clearTimeout(timer)
    translator.stop()
  }
}

export function createEngines(onChange: (s: EngineStatus) => void, onRollback: () => void): EngineManager {
  const local = process.env.LOCALAPPDATA ?? join(os.homedir(), 'AppData', 'Local')
  return new EngineManager({
    dir: process.env.LECTURIEND_USER_DATA ? join(app.getPath('userData'), 'engines') : join(local, app.getName(), 'engines'),
    bundled: { version: supplied.engineVersion, source: 'bundled', llama: bin('llama'), speech: process.env.TRANSCRIBE_LIBRARY },
    host: {
      appVersion: app.getVersion(),
      api: ENGINE_API,
      platform: process.platform,
      architecture: process.arch,
      windows: os.release(),
      speechInterface: (JSON.parse(readFileSync(join(speechFolder, 'contract.json'), 'utf8')) as { header_hash: string }).header_hash
    },
    keys: test ? [test.key] : trusted,
    releases: RELEASES,
    assets: test?.assets ?? `https://github.com/${REPOSITORY}/releases/download/`,
    fetch: (url, init) => net.fetch(url, init),
    test: testEngine,
    log: (e) => log('engine', e),
    onChange,
    onRollback
  })
}
