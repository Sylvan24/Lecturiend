import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanSettings } from '../src/main/clean'
import { appPayload, keyId, parseAppManifest, type AppManifest } from '../src/main/manifest'
import { AppUpdater, type UpdateOptions } from '../src/main/updates'
import type { Settings } from '../src/shared/types'
import type { AppUpdate } from '../src/shared/update'

const pair = (): { key: string; secret: KeyObject } => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), secret: privateKey }
}
const trusted = pair()
const sha = (d: Uint8Array): string => createHash('sha256').update(d).digest('hex')
const root = mkdtempSync(join(tmpdir(), 'lecturiend-updates-'))
const installer = Buffer.from('installer '.repeat(30_000))

let files: Record<string, Buffer> = {}
let tags: { tag_name: string; prerelease: boolean }[] = []
let requests: { path: string; range?: string }[] = []
let respond: ((req: IncomingMessage, res: ServerResponse) => boolean) | null = null
let server: Server
let base = ''
let dir = ''
let launched: string[] = []
let seen: AppUpdate[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname
    requests.push({ path, range: req.headers.range })
    if (respond?.(req, res)) return
    if (path === '/releases') return void res.end(JSON.stringify(tags))
    const file = files[path.replace('/assets/', '')]
    if (!file) return void res.writeHead(404).end()
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    res.writeHead(from ? 206 : 200, from ? { 'content-range': `bytes ${from}-${file.length - 1}/${file.length}` } : {})
    res.end(file.subarray(from))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})
beforeEach(() => {
  dir = join(root, String(Math.random()))
  files = {}
  tags = []
  requests = []
  launched = []
  seen = []
  respond = null
})

function publish(version: string, c: { manifest?: Partial<AppManifest>; secret?: KeyObject; payload?: (raw: Buffer) => Buffer; asset?: Buffer; tag?: string } = {}): void {
  const m: AppManifest = {
    kind: 'lecturiend-app', version, platform: 'win32', architecture: 'x64', minimumVersion: '0.2.0', windows: '10.0.17763', assetName: `Lecturiend-Setup-${version}.exe`,
    size: installer.length, sha256: sha(installer), installedSize: 1000, releaseNotes: { zh: '说明', en: 'Notes' }, publishedAt: '2026-01-01T00:00:00Z',
    signature: { algorithm: 'ed25519', keyId: keyId(trusted.key) }, ...c.manifest
  }
  const raw = Buffer.from(JSON.stringify(m))
  const tag = c.tag ?? `v${version}`
  tags.unshift({ tag_name: tag, prerelease: version.includes('-') })
  files[`${tag}/app-manifest.json`] = raw
  files[`${tag}/app-manifest.sig`] = Buffer.from(sign(null, (c.payload ?? appPayload)(raw), c.secret ?? trusted.secret).toString('base64'))
  files[`${tag}/${m.assetName}`] = c.asset ?? installer
}

/** A new updater on the same folder corresponds to a restart of the application. */
async function start(o: Partial<UpdateOptions> = {}): Promise<AppUpdater> {
  const u = new AppUpdater({
    dir, version: '0.3.0', platform: 'win32', architecture: 'x64', windows: '10.0.22631', keys: [trusted.key], releases: `${base}/releases`, assets: `${base}/assets/`, fetch,
    installed: root, launch: async (p) => void launched.push(p), retryMs: 5, log: () => {}, onChange: (x) => seen.push(x), ...o
  })
  await u.boot()
  return u
}
async function fetched(version = '0.4.0'): Promise<AppUpdater> {
  publish(version)
  const u = await start()
  await u.check()
  await u.download()
  return u
}
const downloads = (): (string | undefined)[] => requests.filter((r) => r.path.endsWith('.exe')).map((r) => r.range)

describe('update of the application', () => {
  it('offers, downloads, verifies and starts a new version only on request', async () => {
    publish('0.4.0')
    const u = await start()
    await u.check()
    expect(u.status).toMatchObject({ state: 'available', version: '0.4.0', size: installer.length, notes: { en: 'Notes' } })
    expect(downloads()).toHaveLength(0)
    expect(await u.install()).toBe(false)
    await u.download()
    expect(u.status).toMatchObject({ state: 'ready', version: '0.4.0' })
    expect(launched).toEqual([])
    expect(await u.install()).toBe(true)
    expect(launched).toEqual([join(dir, '0.4.0', 'Lecturiend-Setup-0.4.0.exe')])
  })

  it('ignores engine releases, pre-releases and older versions', async () => {
    publish('0.3.0')
    publish('0.5.0-rc.1')
    publish('9.0.0', { tag: 'engine-v9.0.0' })
    const u = await start()
    await u.check()
    expect(u.status).toEqual({ state: 'latest' })
  })

  it('rejects manifests that were not signed for the application by the release key', async () => {
    const cases: [Parameters<typeof publish>[1], string][] = [
      [{ secret: pair().secret }, 'signature'],
      // A signature of the release key over the bytes alone, as for an engine.
      [{ payload: (raw) => raw }, 'signature'],
      [{ manifest: { kind: 'engine' as never } }, 'manifest'],
      [{ manifest: { version: '0.3.5' } }, 'manifest'],
      [{ manifest: { assetName: '..\\evil.exe' } }, 'manifest']
    ]
    for (const [change, error] of cases) {
      tags = []
      publish('0.4.0', change)
      const u = await start()
      await u.check()
      expect(u.status).toEqual({ state: 'error', error })
      await u.download()
      expect(await u.install()).toBe(false)
    }
    expect(downloads()).toHaveLength(0)
  })

  it('refers to the download page if a release has no usable description', async () => {
    tags = [{ tag_name: 'v0.4.0', prerelease: false }]
    const u = await start()
    await u.check()
    expect(u.status).toEqual({ state: 'manual', version: '0.4.0' })
    tags = []
    publish('0.5.0', { manifest: { minimumVersion: '0.4.0' } })
    await u.check()
    expect(u.status).toEqual({ state: 'manual', version: '0.5.0' })
  })

  it('continues an interrupted download, also after a restart', async () => {
    publish('0.4.0')
    let cut = 100_000
    respond = (req, res) => {
      if (!req.url!.endsWith('.exe') || !cut) return false
      res.writeHead(200, { 'content-length': installer.length })
      res.write(installer.subarray(0, cut), () => setTimeout(() => res.destroy(), 20))
      cut = 0
      return true
    }
    const u = await start()
    await u.check()
    await u.download()
    expect(u.status.state).toBe('ready')
    expect(downloads()).toEqual([undefined, 'bytes=100000-'])

    const part = join(dir, '0.4.0', 'Lecturiend-Setup-0.4.0.exe')
    writeFileSync(part + '.part', installer.subarray(0, 50_000))
    rmSync(part)
    const again = await start()
    expect(again.status).toMatchObject({ state: 'available', version: '0.4.0', progress: 50_000 / installer.length })
    await again.download()
    expect(again.status.state).toBe('ready')
    expect(downloads().at(-1)).toBe('bytes=50000-')
  })

  it('starts again if the server does not support continuing', async () => {
    publish('0.4.0')
    const u = await start()
    await u.check()
    writeFileSync(join(dir, '0.4.0', 'Lecturiend-Setup-0.4.0.exe.part'), installer.subarray(0, 50_000))
    respond = (req, res) => (req.url!.endsWith('.exe') ? (res.writeHead(200).end(installer), true) : false)
    await u.download()
    expect(u.status.state).toBe('ready')
  })

  it('deletes a changed file and never starts it', async () => {
    const changed = Buffer.from(installer)
    changed[5] ^= 1
    publish('0.4.0', { asset: changed })
    const u = await start()
    await u.check()
    await u.download()
    expect(u.status).toMatchObject({ state: 'error', error: 'checksum' })
    expect(readdirSync(join(dir, '0.4.0')).sort()).toEqual(['app-manifest.json', 'app-manifest.sig'])

    files['v0.4.0/Lecturiend-Setup-0.4.0.exe'] = installer
    await u.download()
    expect(u.status.state).toBe('ready')
    // Changed after the download.
    writeFileSync(join(dir, '0.4.0', 'Lecturiend-Setup-0.4.0.exe'), changed)
    expect(await u.install()).toBe(false)
    expect(u.status).toMatchObject({ state: 'error', error: 'checksum' })
    expect(launched).toEqual([])
  })

  it('keeps the downloaded part when the user cancels', async () => {
    publish('0.4.0')
    respond = (req, res) => {
      if (!req.url!.endsWith('.exe')) return false
      res.writeHead(200)
      res.write(installer.subarray(0, 80_000))
      return true
    }
    const u = await start()
    await u.check()
    const running = u.download()
    while (!existsSync(join(dir, '0.4.0', 'Lecturiend-Setup-0.4.0.exe.part')) || !readFileSync(join(dir, '0.4.0', 'Lecturiend-Setup-0.4.0.exe.part')).length) await new Promise((r) => setTimeout(r, 5))
    u.cancel()
    await running
    expect(u.status).toMatchObject({ state: 'available', version: '0.4.0' })
    expect(u.status.progress).toBeGreaterThan(0)
  })

  it('does not download a verified version again and can be installed later', async () => {
    await fetched()
    const n = downloads().length
    const u = await start()
    expect(u.status.state).toBe('ready')
    await u.check()
    await u.download()
    expect(u.status.state).toBe('ready')
    expect(downloads()).toHaveLength(n)
    // Without a connection, it remains available.
    const offline = await start({ fetch: async () => { throw new Error('offline') } })
    await offline.check()
    expect(offline.status.state).toBe('ready')
  })

  it('reports an installation that was not completed and cleans up after a successful one', async () => {
    expect(await (await fetched()).install()).toBe(true)
    const u = await start()
    expect(u.status).toMatchObject({ state: 'error', error: 'not-installed', version: '0.4.0' })
    expect(await u.install()).toBe(true)
    await start({ version: '0.4.0' })
    expect(readdirSync(dir)).toEqual([])
  })

  it('replaces a downloaded version by a newer one', async () => {
    const u = await fetched()
    publish('0.5.0')
    await u.check()
    expect(u.status).toMatchObject({ state: 'available', version: '0.5.0' })
    expect(readdirSync(dir)).toEqual(['0.5.0'])
  })

  it('does not start if the free space of the installation folder is unknown', async () => {
    publish('0.4.0', { manifest: { installedSize: 9e9 } })
    const u = await start({ installed: 'Q:\\missing' })
    await u.check()
    await u.download()
    expect(await u.install()).toBe(false)
    expect(launched).toEqual([])
    const m = parseAppManifest(files['v0.4.0/app-manifest.json'])
    expect(m.installedSize).toBe(9e9)
  })

  it('keeps the choice made for engine updates in earlier versions', () => {
    const base = { updateChecks: false, appDownloads: false, engineDownloads: false, overlay: {}, slowUntil: {} } as unknown as Settings
    expect(cleanSettings({ engineChecks: true }, base)).toMatchObject({ updateChecks: true, appDownloads: false, engineDownloads: false })
    expect(cleanSettings({ engineChecks: true, updateChecks: false }, base).updateChecks).toBe(false)
  })
})
