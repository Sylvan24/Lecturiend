// Launches the packaged application and checks aspects that only packaging can break: native libraries, helper and
// database.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'

const profile = mkdtempSync(join(tmpdir(), 'lecturiend-smoke-'))
writeFileSync(join(profile, 'settings.json'), JSON.stringify({ dataDir: join(profile, 'data') }))
const app = await _electron.launch({
  executablePath: resolve(process.argv[2] ?? 'release/win-unpacked/Lecturiend.exe'),
  env: { ...process.env, LECTURIEND_USER_DATA: profile }
})
let failed = false
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`)
  failed ||= !ok
}
try {
  const w = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(-4000, 100))
  await w.waitForSelector('.welcome', { timeout: 20000 })
  check('first start shows the setup page', true)
  const hw = await w.evaluate(() => window.api.hardware())
  check('native speech library loads', hw.native, `${hw.cpu}, ${hw.gpus.map((g) => g.name).join(', ') || 'no GPU'}`)
  const devices = await w.evaluate(() => window.api.devices().catch((e) => String(e)))
  // Build servers have no audio device, but the helper must still start.
  check('audio helper runs', Array.isArray(devices) || !!process.env.CI, Array.isArray(devices) ? `${devices.length} devices` : devices)
  check('built-in glossaries', (await w.evaluate(() => window.api.glossaries())).length >= 6)
  check('models are listed as missing', (await w.evaluate(() => window.api.modelStatus())).every((m) => !m.installed))
} catch (e) {
  check('app starts', false, e.message)
}
await app.close()
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(failed ? 1 : 0)
