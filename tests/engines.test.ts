import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { EngineManager, type EngineOptions, type Runtime } from '../src/main/engines'
import { incompatibility, keyId, parseManifest, REQUIRED, safePath, type EngineManifest, type Host } from '../src/main/manifest'
import { engineVersions, newestVersion } from '../src/shared/version'

const pair = (): { key: string; secret: KeyObject } => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), secret: privateKey }
}
const trusted = pair()
const sha = (d: Uint8Array): string => createHash('sha256').update(d).digest('hex')
const host: Host = { appVersion: '0.2.0', api: 1, platform: 'win32', architecture: 'x64', windows: '10.0.22631', speechInterface: 'abc' }

interface Published {
  files: Record<string, Uint8Array>
  tag: string
  prerelease?: boolean
}
let releases: Published[] = []
let respond: ((path: string, res: ServerResponse) => boolean) | null = null
let server: Server
let base = ''
const root = mkdtempSync(join(tmpdir(), 'lecturiend-engines-'))

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x')
    if (respond?.(url.pathname, res)) return
    if (url.pathname === '/releases') {
      const page = Number(url.searchParams.get('page'))
      const all = releases.map((r) => ({ tag_name: r.tag, prerelease: r.prerelease ?? false }))
      return void res.end(JSON.stringify(all.slice((page - 1) * 100, page * 100)))
    }
    const [, , tag, name] = url.pathname.split('/')
    const file = releases.find((r) => r.tag === tag)?.files[name]
    res.statusCode = file ? 200 : 404
    res.end(file)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

interface Change {
  manifest?: Partial<EngineManifest>
  /** Content of the archive if it differs from the declared one. */
  zip?: (files: Record<string, Uint8Array>) => Record<string, Uint8Array>
  /** Applied to the finished package. */
  asset?: (d: Uint8Array) => Uint8Array
  /** Applied to the manifest after it has been signed. */
  after?: (d: string) => string
  secret?: KeyObject
  tag?: string
}
function publish(version: string, c: Change = {}): void {
  const content = Object.fromEntries(REQUIRED.map((p) => [p, Buffer.from(`${p} ${version} `.repeat(500))]))
  const zip = zipSync(c.zip?.({ ...content }) ?? content)
  const manifest: EngineManifest = {
    engineVersion: version, engineApiVersion: 1, platform: 'win32', architecture: 'x64', minimumAppVersion: '0.2.0-rc.2', maximumAppVersion: null,
    supportedBackends: ['vulkan', 'cpu'], supportedModelFormats: ['gguf'], requiredRuntime: { windows: '10.0.17763', speechInterface: 'abc' }, components: {},
    assetName: `Lecturiend-Engine-${version}-win-x64.zip`, size: zip.length, sha256: sha(zip),
    files: Object.entries(content).map(([path, d]) => ({ path, size: d.length, sha256: sha(d) })),
    releaseNotes: { zh: '说明', en: 'Notes' }, publishedAt: '2026-01-01T00:00:00Z', signature: { algorithm: 'ed25519', keyId: keyId(trusted.key) }, ...c.manifest
  }
  const raw = JSON.stringify(manifest)
  releases.unshift({
    tag: c.tag ?? `engine-v${version}`,
    prerelease: version.includes('-'),
    files: {
      'engine-manifest.json': Buffer.from(c.after?.(raw) ?? raw),
      'engine-manifest.sig': Buffer.from(sign(null, Buffer.from(raw), c.secret ?? trusted.secret).toString('base64')),
      [manifest.assetName]: c.asset?.(zip) ?? zip
    }
  })
}

let dir = ''
let tests: { version: string; complete: boolean }[] = []
let broken: (r: Runtime, complete: boolean) => boolean
let rollbacks = 0
const bundled: Runtime = { version: '1.0.0', source: 'bundled', llama: 'bundled/llama', speech: undefined }

/** A new manager on the same folder corresponds to a restart of the application. */
async function start(o: Partial<EngineOptions> = {}): Promise<EngineManager> {
  const m = new EngineManager({
    dir, bundled, host, keys: [trusted.key], releases: `${base}/releases`, assets: `${base}/assets/`, fetch,
    async test(r, complete) {
      tests.push({ version: r.version, complete })
      if (broken(r, complete)) throw new Error('does not work')
    },
    log: () => {}, onChange: () => {}, onRollback: () => rollbacks++, ...o
  })
  await m.boot()
  return m
}
const state = (): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'active.json'), 'utf8')) as Record<string, unknown>
async function update(m: EngineManager): Promise<void> {
  await m.check()
  await m.install()
}
/** Installs and activates a version as a user would. */
async function upgrade(version: string): Promise<EngineManager> {
  publish(version)
  await update(await start())
  return start()
}

beforeEach(() => {
  dir = join(root, String(Math.random()))
  releases = []
  respond = null
  tests = []
  broken = () => false
  rollbacks = 0
})

describe('engine update', () => {
  it('installs beside the old version, activates after a restart and keeps the predecessor', async () => {
    publish('1.0.1')
    const m = await start()
    expect(m.runtime).toBe(bundled)
    await m.check()
    expect(m.status.update).toMatchObject({ state: 'available', version: '1.0.1', notes: { en: 'Notes' } })
    await m.install()
    expect(m.status.update.state).toBe('ready')
    // The running engine does not change before the restart.
    expect(m.runtime).toBe(bundled)
    const n = await start()
    expect(n.runtime).toEqual({ version: '1.0.1', source: 'external', llama: join(dir, '1.0.1', 'llama'), speech: join(dir, '1.0.1', 'speech', 'transcribe.dll') })
    expect(tests).toEqual([{ version: '1.0.1', complete: false }, { version: '1.0.1', complete: true }])
    expect(existsSync(join(dir, 'staging'))).toBe(false)
    const o = await upgrade('1.0.2')
    expect(o.runtime.version).toBe('1.0.2')
    expect(o.status.rollback).toEqual({ version: '1.0.1', source: 'external' })
    const p = await upgrade('1.0.3')
    expect(p.runtime.version).toBe('1.0.3')
    // Only the last version that worked is kept.
    expect([existsSync(join(dir, '1.0.1')), existsSync(join(dir, '1.0.2'))]).toEqual([false, true])
  })
  it('does not offer the engine that is being activated', async () => {
    publish('1.0.1')
    await update(await start())
    let finish = (): void => {}
    let reached = (): void => {}
    const testing = new Promise<void>((r) => (reached = r))
    const m = new EngineManager({
      dir, bundled, host, keys: [trusted.key], releases: `${base}/releases`, assets: `${base}/assets/`, fetch,
      test: () => (reached(), new Promise<void>((r) => (finish = r))), log: () => {}, onChange: () => {}, onRollback: () => {}
    })
    const booted = m.boot()
    await testing
    // The user selects "Check for updates" while the new engine is still being tested, twice.
    const checks = [m.check(), m.check()]
    await new Promise((r) => setTimeout(r, 200))
    finish()
    await Promise.all([booted, ...checks])
    expect(m.status).toMatchObject({ version: '1.0.1', update: { state: 'latest' } })
  })
  it('does nothing without a trusted key', async () => {
    publish('1.0.1')
    const m = await start({ keys: [] })
    let asked = false
    respond = () => (asked = true)
    await m.check()
    expect(asked).toBe(false)
    expect(m.status).toMatchObject({ updatable: false, version: '1.0.0', update: { state: 'idle' } })
  })
  const other = pair()
  it.each<[string, string, Change]>([
    ['a manifest changed after signing', 'signature', { after: (d) => d.replace('"engineApiVersion":1', '"engineApiVersion":1 ') }],
    ['the signature of another key', 'signature', { secret: other.secret }],
    ['an old manifest under a new tag', 'manifest', { tag: 'engine-v9.0.0' }],
    ['a damaged package', 'checksum', { asset: (d) => d.map((x, i) => (i === 100 ? x ^ 1 : x)) }],
    ['a longer package', 'checksum', { asset: (d) => Buffer.concat([d, d]) }],
    ['a truncated package', 'network', { asset: (d) => d.subarray(0, d.length / 2) }],
    ['a missing library', 'content', { zip: ({ 'llama/llama.dll': _, ...rest }) => rest }],
    ['a changed library', 'content', { zip: (f) => ({ ...f, 'llama/llama.dll': Buffer.from('other') }) }],
    ['a file that is not declared', 'content', { zip: (f) => ({ ...f, 'llama/version.dll': Buffer.from('x') }) }],
    ['a file outside the folder', 'content', { zip: (f) => ({ ...f, '../../evil.exe': Buffer.from('x') }) }],
    ['a declared path outside the folder', 'manifest', { manifest: { files: REQUIRED.map((p) => ({ path: p, size: 1, sha256: 'a'.repeat(64) })).concat({ path: '../evil.exe', size: 1, sha256: 'a'.repeat(64) }) } }]
  ])('rejects %s', async (_name, error, change) => {
    publish('1.0.1', change)
    const m = await start()
    await update(m)
    expect(m.status.update).toMatchObject({ state: 'error', error })
    expect(m.runtime).toBe(bundled)
    expect(existsSync(join(dir, 'staging'))).toBe(false)
    expect((await start()).runtime).toBe(bundled)
    expect(existsSync(join(root, 'evil.exe'))).toBe(false)
  })
  it('does not offer engines for another interface, platform or application version', async () => {
    for (const manifest of [{ engineApiVersion: 2 }, { architecture: 'arm64' }, { minimumAppVersion: '0.3.0' }, { maximumAppVersion: '0.1.0' }, { supportedModelFormats: ['onnx'] }, { requiredRuntime: { windows: '10.0.17763', speechInterface: 'new' } }]) {
      releases = []
      publish('1.0.1', { manifest })
      const m = await start()
      await m.check()
      expect(m.status.update).toMatchObject({ state: 'incompatible', version: '1.0.1' })
    }
    // An older compatible version is offered instead.
    releases = []
    publish('1.0.1')
    publish('1.1.0', { manifest: { engineApiVersion: 2 } })
    const m = await start()
    await m.check()
    expect(m.status.update).toMatchObject({ state: 'available', version: '1.0.1' })
  })
  it('finds a compatible version behind any number of incompatible or defective ones', async () => {
    publish('1.0.1')
    for (let i = 0; i < 12; i++) publish(`1.${i + 1}.0`, { manifest: { minimumAppVersion: '0.3.0' } })
    publish('2.0.0', { secret: other.secret })
    releases.unshift({ tag: 'engine-v2.0.1', files: {} })
    const m = await start()
    await m.check()
    expect(m.status.update).toMatchObject({ state: 'available', version: '1.0.1' })
    // Without an alternative, the defect is reported.
    releases = releases.filter((r) => r.tag === 'engine-v2.0.0')
    await m.check()
    expect(m.status.update).toMatchObject({ state: 'error', error: 'signature' })
    // A failure of the server must not lead to an older version.
    publish('1.0.1')
    publish('1.0.2')
    respond = (p, res) => p.includes('1.0.2') && ((res.statusCode = 503), res.end(), true)
    await m.check()
    expect(m.status.update).toMatchObject({ state: 'error', error: 'network' })
  })
  it('reports a missing network and an interrupted download, and succeeds later', async () => {
    publish('1.0.1')
    const m = await start()
    respond = (_p, res) => (res.destroy(), true)
    await m.check()
    expect(m.status.update).toMatchObject({ state: 'error', error: 'network' })
    respond = (p, res) => {
      if (!p.endsWith('.zip')) return false
      res.writeHead(200, { 'content-length': '5000' })
      res.write(Buffer.alloc(1000), () => res.destroy())
      return true
    }
    await update(m)
    expect(m.status.update).toMatchObject({ state: 'error', error: 'network' })
    respond = null
    await m.install()
    expect(m.status.update.state).toBe('ready')
  })
  it('can be cancelled during the download', async () => {
    publish('1.0.1')
    const m = await start()
    await m.check()
    respond = (p, res) => p.endsWith('.zip') && (res.write('x'), true)
    const done = m.install()
    setTimeout(() => m.cancel(), 50)
    await done
    expect(m.status.update).toMatchObject({ state: 'available', version: '1.0.1' })
    expect(existsSync(join(dir, 'staging'))).toBe(false)
  })
  it('removes the remains of an update that was interrupted by the end of the application', async () => {
    mkdirSync(join(dir, 'staging', '1.0.1'), { recursive: true })
    mkdirSync(join(dir, '1.0.1'), { recursive: true })
    writeFileSync(join(dir, 'active.json'), '{"active":')
    const m = await start()
    expect(m.runtime).toBe(bundled)
    expect([existsSync(join(dir, 'staging')), existsSync(join(dir, '1.0.1'))]).toEqual([false, false])
  })
})

describe('engine rollback', () => {
  it('rejects an engine that fails its test before the installation', async () => {
    publish('1.0.1')
    broken = () => true
    const m = await start()
    await update(m)
    expect(m.status.update).toMatchObject({ state: 'error', error: 'self-test' })
    expect(existsSync(join(dir, '1.0.1'))).toBe(false)
  })
  it('returns to the predecessor if the new engine does not start', async () => {
    await upgrade('1.0.1')
    broken = (r, complete) => complete && r.version === '1.0.2'
    const m = await upgrade('1.0.2')
    expect(m.runtime.version).toBe('1.0.1')
    expect(rollbacks).toBe(1)
    expect(state()).toMatchObject({ active: '1.0.1', pending: null, failed: ['1.0.2'] })
    // No repeated attempts, and the version is marked if the user looks for updates.
    tests = []
    const n = await start()
    expect([tests.length, rollbacks, n.runtime.version]).toEqual([0, 1, '1.0.1'])
    await n.check()
    expect(n.status.update).toMatchObject({ state: 'available', version: '1.0.2', failedBefore: true })
  })
  it('gives up if the application ends during each activation', async () => {
    publish('1.0.1')
    await update(await start())
    const hang = (): Promise<void> => new Promise(() => {})
    for (let i = 0; i < 2; i++) {
      void start({ test: hang })
      await expect.poll(() => state().attempts).toBe(i + 1)
    }
    const m = await start()
    expect(m.runtime).toBe(bundled)
    expect(state()).toMatchObject({ pending: null, failed: ['1.0.1'] })
  })
  it('replaces a new engine after repeated crashes, but not one that has worked', async () => {
    const m = await upgrade('1.0.1')
    m.prove()
    expect(m.demote()).toBe(false)
    const n = await upgrade('1.0.2')
    expect(n.demote()).toBe(true)
    expect(n.runtime.version).toBe('1.0.1')
    expect(n.demote()).toBe(false)
    await expect.poll(() => state()).toMatchObject({ active: '1.0.1', failed: ['1.0.2'] })
    expect((await start()).runtime.version).toBe('1.0.1')
  })
  it('uses the predecessor or the bundled engine if files are damaged', async () => {
    await upgrade('1.0.1')
    await upgrade('1.0.2')
    writeFileSync(join(dir, '1.0.2', 'llama', 'llama.dll'), 'damaged')
    const m = await start()
    expect([m.runtime.version, rollbacks]).toEqual(['1.0.1', 1])
    rmSync(join(dir, '1.0.1', 'speech'), { recursive: true })
    const n = await start()
    expect([n.runtime, rollbacks]).toEqual([bundled, 2])
    expect((await start()).runtime).toBe(bundled)
    expect(rollbacks).toBe(2)
  })
  it('does not return to a damaged predecessor', async () => {
    await upgrade('1.0.1')
    await upgrade('1.0.2')
    writeFileSync(join(dir, '1.0.1', 'llama', 'llama.dll'), 'damaged')
    const m = await start()
    expect([m.runtime.version, rollbacks]).toEqual(['1.0.2', 0])
    expect(m.status.rollback).toEqual({ version: '1.0.0', source: 'bundled' })
    m.rollback()
    expect(m.runtime).toBe(bundled)
    await expect.poll(() => state().active).toBe(null)
  })
  it('returns to the bundled engine at the request of the user', async () => {
    const m = await upgrade('1.0.1')
    expect(m.status.rollback).toEqual({ version: '1.0.0', source: 'bundled' })
    m.rollback()
    expect(m.runtime).toBe(bundled)
    await expect.poll(() => state().active).toBe(null)
    expect((await start()).runtime).toBe(bundled)
  })
  it('follows an update or a downgrade of the application', async () => {
    await upgrade('1.0.1')
    expect((await start({ host: { ...host, appVersion: '0.3.0' } })).runtime.version).toBe('1.0.1')
    // An older application does not know this engine.
    expect((await start({ host: { ...host, appVersion: '0.1.0' } })).runtime).toBe(bundled)
    await upgrade('1.0.2')
    const newer = { ...bundled, version: '1.1.0' }
    expect((await start({ bundled: newer })).runtime).toBe(newer)
  })
})

describe('releases', () => {
  const r = (tag_name: string, prerelease = false): { tag_name: string; prerelease: boolean } => ({ tag_name, prerelease })
  it('of the engine and the application are independent', async () => {
    const all = [r('engine-v9.0.0'), r('v0.2.1'), r('engine-v1.0.1'), r('v0.3.0-rc.1', true), r('engine-v1.1.0-beta.1', true)]
    expect(newestVersion(all, '0.2.0')).toBe('0.2.1')
    expect(newestVersion(all, '0.2.0-rc.2')).toBe('0.3.0-rc.1')
    expect(engineVersions(all, '0.2.0')).toEqual(['9.0.0', '1.0.1'])
    expect(engineVersions(all, '0.2.0-rc.2')).toEqual(['9.0.0', '1.1.0-beta.1', '1.0.1'])
    // A pre-release that was published without the flag is still recognized by its version.
    expect(newestVersion([r('v0.3.0-rc.1')], '0.2.0')).toBeNull()
  })
  it('are found on later pages', async () => {
    publish('1.0.1')
    releases = [...Array.from({ length: 250 }, (_, i) => ({ tag: `v0.1.${i}`, files: {} })), ...releases]
    const m = await start()
    await m.check()
    expect(m.status.update).toMatchObject({ state: 'available', version: '1.0.1' })
  })
})

describe('manifest', () => {
  it('accepts only safe paths', () => {
    for (const p of ['llama/a.dll', 'speech/licenses/LICENSE.ggml', 'a+b-c_d.txt']) expect(safePath(p)).toBe(true)
    for (const p of ['../a', 'a/../b', '/a', 'C:/a', 'C:a', 'a\\b', 'a/', 'a//b', 'con', 'NUL.txt', 'a.', 'a:b', '.hidden', '', 'a/b/c/d/e']) expect(safePath(p)).toBe(false)
  })
  it('rejects incomplete, oversized and ambiguous descriptions', () => {
    publish('1.0.1')
    const good = JSON.parse(Buffer.from(releases[0].files['engine-manifest.json']).toString()) as EngineManifest
    const parse = (c: object): unknown => parseManifest(Buffer.from(JSON.stringify({ ...good, ...c })))
    expect(() => parse({})).not.toThrow()
    for (const c of [{ files: good.files.slice(1) }, { files: [...good.files, { ...good.files[0], path: good.files[0].path.toUpperCase() }] }, { size: 1e12 }, { sha256: 'x' }, { engineVersion: '1.0' }, { assetName: '../a.zip' }, { signature: { algorithm: 'none' } }]) {
      expect(() => parse(c)).toThrow()
    }
    expect(incompatibility(good, host)).toBeNull()
    expect(incompatibility(good, { ...host, windows: '10.0.10240' })).toBe('windows')
  })
})
