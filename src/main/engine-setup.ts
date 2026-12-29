import { app, net } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import trusted from '../../engine-keys.json'
import supplied from '../../engine.json'
import { ENGINE_API, type EngineStatus } from '../shared/engine'
import type { CudaDriver, CudaLibraries, CudaStatus } from '../shared/cuda'
import type { AppUpdate } from '../shared/update'
import { cardsOf, supports, translatorDevice } from '../shared/cards'
import { model, TIERS } from '../shared/catalog'
import { Translator, type TranslatorDevice } from '../engine/translator'
import { CudaManager } from './cuda'
import { EngineManager, type Runtime } from './engines'
import { freeVramMiB, probeLibrary } from './hardware'
import { log } from './log'
import { isInstalled, modelPath } from './models'
import { bin } from './paths'
import { ProfileManager } from './profile'
import { getSettings } from './settings'
import { AppUpdater } from './updates'

/** Release source and key of a local test server. Null unless the build was configured for tests of the update. */
declare const __ENGINE_TEST__: { key: string; releases: string; assets: string } | null
const test = __ENGINE_TEST__
/** Such a build must never work on real data. An installation with another name still uses the same profile. */
export const needsProfile = test !== null && !process.env.LECTURIEND_USER_DATA

const run = promisify(execFile)
const REPOSITORY = 'Sylvan24/Lecturiend'
const RELEASES = test?.releases ?? `https://api.github.com/repos/${REPOSITORY}/releases`
const ASSETS = test?.assets ?? `https://github.com/${REPOSITORY}/releases/download/`

/** Duration after which a test of the models is considered failed. */
const TEST_MS = 90_000
/** Memory for computations in addition to the size of the model file. */
const MODEL_FACTOR = 1.3

/** Runs the native helper and returns its output. */
export const helper = async (args: string[]): Promise<string> =>
  (await run(bin('bin', 'lecturiend-helper.exe'), args, { windowsHide: true, encoding: 'utf8', timeout: 20_000 })).stdout

export const speechFolder = app.isPackaged ? dirname(process.env.TRANSCRIBE_LIBRARY!) : join(app.getAppPath(), 'node_modules/@transcribe-cpp/win32-x64-cpu-vulkan')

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
  const devices = await probeLibrary({ library: r.speech, model: vad })
  if (!devices.length) throw new Error('the speech library found no device')
  const mt = complete ? ['mt-s', 'mt-m', 'mt-l'].find(has) : undefined
  if (!mt) return
  const path = modelPath(models, mt)
  // The selected hardware is not known before the engine has been selected, so it is not queried here.
  const card = tier === 'auto' || TIERS[tier].gpu ? cardsOf(devices).find((g) => !g.integrated) ?? null : null
  // Without sufficient free memory, a failure on the graphics card would not be caused by the engine.
  const fits = card !== null && ((await freeVramMiB(card)) ?? 0) * 1048576 > statSync(path).size * MODEL_FACTOR
  await translateOnce(r.llama, path, fits ? translatorDevice(card, 'vulkan', null) : null)
}

/** Translates one sentence and returns the interface that the program has used for it. */
async function translateOnce(llama: string, path: string, device: TranslatorDevice | null): Promise<string | null> {
  const translator = new Translator({
    helperPath: bin('bin', 'lecturiend-helper.exe'),
    serverPath: join(llama, 'llama-server.exe'),
    modelPath: path,
    device,
    // The purpose is a correct result, not speed.
    threads: { write: 2, read: 2 },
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
    return translator.via
  } finally {
    clearTimeout(timer)
    translator.stop()
  }
}

/** Computes with both CUDA libraries, each together with the installed models of the user. */
async function testCuda(l: CudaLibraries, r: Runtime): Promise<void> {
  const models = join(getSettings().dataDir, 'models')
  const has = (id: string): boolean => isInstalled(models, model(id))
  const devices = await probeLibrary({ library: r.speech, cuda: l.speech, ...(has('vad') && { model: modelPath(models, 'vad'), kind: 'cuda' }) })
  const card = cardsOf(devices).find((g) => !g.integrated && supports(g, 'cuda'))
  if (!card) throw new Error('the speech library found no CUDA device')
  const mt = ['mt-s', 'mt-m', 'mt-l'].find(has)
  // Without a model or sufficient free memory, the first session is the test. It falls back to Vulkan if it fails.
  if (!mt || card.memoryFree < statSync(modelPath(models, mt)).size * MODEL_FACTOR) return
  const via = await translateOnce(r.llama, modelPath(models, mt), translatorDevice(card, 'cuda', l.llama))
  if (via !== 'cuda') throw new Error(`the translation program uses ${via}`)
}

const localDir = (name: string): string =>
  process.env.LECTURIEND_USER_DATA
    ? join(app.getPath('userData'), name)
    : join(process.env.LOCALAPPDATA ?? join(os.homedir(), 'AppData', 'Local'), app.getName(), name)

/** Updates of the application come from the same releases as those of the engine and are signed with the same key. */
export function createUpdater(onChange: (u: AppUpdate) => void): AppUpdater {
  return new AppUpdater({
    dir: localDir('updates'),
    version: app.getVersion(),
    platform: process.platform,
    architecture: process.arch,
    windows: os.release(),
    keys: test ? [test.key] : trusted,
    releases: RELEASES,
    assets: ASSETS,
    fetch: (url, init) => net.fetch(url, init),
    installed: dirname(app.getPath('exe')),
    launch: (installer) =>
      new Promise((resolve, reject) => {
        // Installs into the existing folder without questions, waits for the end of this process and starts the new version.
        const child = spawn(installer, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' })
        child.once('error', reject)
        child.once('spawn', () => {
          child.unref()
          resolve()
        })
      }),
    log: (e) => log('update', e),
    onChange
  })
}

export const createProfiles = (engine: () => string, idle: () => boolean): ProfileManager =>
  new ProfileManager({ dir: localDir('profiles'), app: app.getVersion(), engine, logical: () => os.availableParallelism(), helper, idle, log: (e) => log('hardware', e) })

export function createEngines(onChange: (s: EngineStatus) => void, onRollback: () => void): EngineManager {
  return new EngineManager({
    dir: localDir('engines'),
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
    assets: ASSETS,
    fetch: (url, init) => net.fetch(url, init),
    test: testEngine,
    log: (e) => log('engine', e),
    onChange,
    onRollback
  })
}

export const createCuda = (engine: () => Runtime, onChange: (s: CudaStatus) => void): CudaManager =>
  new CudaManager({
    dir: localDir('cuda'),
    platform: process.platform,
    architecture: process.arch,
    keys: test ? [test.key] : trusted,
    assets: ASSETS,
    fetch: (url, init) => net.fetch(url, init),
    engine: () => ({ version: engine().version, llama: engine().llama, speech: engine().speech ? dirname(engine().speech!) : speechFolder }),
    driver: async () => JSON.parse(await helper(['cuda'])) as CudaDriver,
    test: (l) => testCuda(l, engine()),
    log: (e) => log('cuda', e),
    onChange
  })
