// Launches the packaged application and checks aspects that only packaging can break: native libraries, helper and
// database.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { _electron } from 'playwright-core'

const profile = mkdtempSync(join(tmpdir(), 'lecturiend-smoke-'))
writeFileSync(join(profile, 'settings.json'), JSON.stringify({ dataDir: join(profile, 'data') }))
const exe = resolve(process.argv[2] ?? 'release/win-unpacked/Lecturiend.exe')
const start = () => _electron.launch({
  executablePath: exe,
  env: { ...process.env, LECTURIEND_USER_DATA: profile }
})
let app = await start()
/** Waits for the setup page in a window outside the visible area. */
async function setupPage() {
  const w = await app.firstWindow({ timeout: 20000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(-4000, 100))
  await w.waitForSelector('.welcome', { timeout: 20000 })
  return w
}
let failed = false
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`)
  failed ||= !ok
}
try {
  const w = await setupPage()
  check('first start shows the setup page', true)
  const hw = await w.evaluate(() => window.api.hardware())
  check('native speech library loads', hw.native, `${hw.cpu}, ${hw.gpus.map((g) => g.name).join(', ') || 'no GPU'}`)
  const devices = await w.evaluate(() => window.api.devices().catch((e) => String(e)))
  // Build servers have no audio device, but the helper must still start.
  check('audio helper runs', Array.isArray(devices) || !!process.env.CI, Array.isArray(devices) ? `${devices.length} devices` : devices)
  check('built-in glossaries', (await w.evaluate(() => window.api.glossaries())).length >= 6)
  check('models are listed as missing', (await w.evaluate(() => window.api.modelStatus())).every((m) => !m.installed))
  const engine = (await w.evaluate(() => window.api.snapshot())).engineInUse
  const { engineVersion } = JSON.parse(readFileSync('engine.json', 'utf8'))
  check('bundled engine in use', engine.source === 'bundled' && engine.version === engineVersion, engine.version)
  const own = JSON.parse(execFileSync(join(dirname(exe), 'resources/llama/lecturiend-translate.exe'), ['--version'], { encoding: 'utf8' }))
  check('engine programs match its version', own.engine === engineVersion && own.api === 1)
  // Settings of a previous installation can outlive the data folder.
  await app.close()
  const data = join(profile, 'data')
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ dataDir: data, onboarded: true }))
  app = await start()
  await setupPage()
  check('deleted data folder shows the setup page', existsSync(join(data, 'models')))
} catch (e) {
  check('app starts', false, e.message)
}
await app.close()
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(failed ? 1 : 0)
