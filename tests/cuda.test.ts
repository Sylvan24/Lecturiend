import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { CudaManager, type CudaOptions } from '../src/main/cuda'
import { CUDA_LIBRARIES, cudaPayload, parseCudaManifest, type CudaManifest } from '../src/main/manifest'
import { CUDA_CAPABILITIES, CUDA_DRIVER, obstacleOf, runsOn, type CudaDriver, type CudaLibraries } from '../src/shared/cuda'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const sha = (d: Uint8Array | string): string => createHash('sha256').update(d).digest('hex')
const root = mkdtempSync(join(tmpdir(), 'lecturiend-cuda-'))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

const card = { name: 'Test card', uuid: 'a', pci: '01:00.0', capability: '8.9', memory: 12e9, integrated: false }
const computer: CudaDriver = { driver: 13050, devices: [card] }

let dir = ''
let served: Record<string, Uint8Array> = {}
let requests: string[] = []
let engine = '1.3.0'
let tested: CudaLibraries[] = []
let works = true
let driver: CudaDriver = computer

/** The ggml libraries of an engine. Their content decides whether a component fits. */
function engineWith(ggml: string): void {
  for (const f of ['llama', 'speech']) {
    mkdirSync(join(dir, 'engine', f), { recursive: true })
    writeFileSync(join(dir, 'engine', f, 'ggml-base.dll'), `${ggml} ${f}`)
  }
}

interface Change {
  manifest?: Partial<CudaManifest>
  asset?: (d: Uint8Array) => Uint8Array
  after?: (raw: string) => string
  /** Signed as if it were the description of an engine. */
  otherPurpose?: boolean
}
function publish(version = '1.3.0', c: Change = {}): void {
  const content = Object.fromEntries([...Object.values(CUDA_LIBRARIES), 'licenses/LICENSE'].map((p) => [p, Buffer.from(`${p} ${version} `.repeat(300))]))
  const zip = zipSync(content)
  const manifest: CudaManifest = {
    kind: 'lecturiend-cuda', version, interfaceVersion: 1, platform: 'win32', architecture: 'x64',
    requires: ['llama', 'speech'].map((f) => ({ path: `${f}/ggml-base.dll`, sha256: sha(`A ${f}`) })),
    minimumDriver: CUDA_DRIVER, capabilities: CUDA_CAPABILITIES, assetName: `cuda-${version}.zip`, size: zip.length, sha256: sha(zip),
    files: Object.entries(content).map(([path, d]) => ({ path, size: d.length, sha256: sha(d) })),
    publishedAt: '2027-01-01T00:00:00Z', signature: { algorithm: 'ed25519', keyId: 'x' }, ...c.manifest
  }
  const raw = Buffer.from(JSON.stringify(manifest))
  const base = `engine-v${engine}/`
  served[base + 'cuda-manifest.json'] = Buffer.from(c.after?.(raw.toString()) ?? raw)
  served[base + 'cuda-manifest.sig'] = Buffer.from(sign(null, c.otherPurpose ? raw : cudaPayload(raw), privateKey).toString('base64'))
  served[base + manifest.assetName] = c.asset?.(zip) ?? zip
}

/** A new manager on the same folder corresponds to a restart of the application. */
async function start(o: Partial<CudaOptions> = {}): Promise<CudaManager> {
  const m = new CudaManager({
    dir: join(dir, 'cuda'), platform: 'win32', architecture: 'x64', keys: [key], assets: 'https://x/',
    fetch: async (url) => {
      const path = String(url).slice('https://x/'.length)
      requests.push(path)
      const d = served[path]
      return new Response(d ? Buffer.from(d) : null, { status: d ? 200 : 404 })
    },
    engine: () => ({ version: engine, llama: join(dir, 'engine/llama'), speech: join(dir, 'engine/speech') }),
    driver: async () => driver,
    async test(l) {
      tested.push(l)
      if (!works) throw new Error('does not work')
    },
    log: () => {}, onChange: () => {}, ...o
  })
  await m.boot()
  return m
}
async function installed(): Promise<CudaManager> {
  publish()
  const m = await start()
  await m.install()
  return m
}

beforeEach(() => {
  dir = join(root, String(Math.random()))
  served = {}
  requests = []
  tested = []
  engine = '1.3.0'
  works = true
  driver = computer
  engineWith('A')
})

describe('CUDA component', () => {
  it('is offered, installed, tested and used without a restart', async () => {
    publish()
    const m = await start()
    expect(m.active).toBeNull()
    await m.check()
    expect(m.status.download).toMatchObject({ state: 'available', version: '1.3.0' })
    await m.install()
    expect(m.status).toMatchObject({ installed: '1.3.0', active: true, failed: false, download: { state: 'idle' } })
    expect(tested).toHaveLength(1)
    expect(existsSync(m.active!.speech) && existsSync(m.active!.llama)).toBe(true)
    // The files of the engine are not touched.
    expect(readFileSync(join(dir, 'engine/llama/ggml-base.dll'), 'utf8')).toBe('A llama')
    expect((await start()).active).toEqual(m.active)
  })

  it('is neither requested nor offered on unsuitable computers', async () => {
    publish()
    for (const [d, obstacle] of [
      [{ driver: null, devices: [] }, 'card'],
      [{ driver: 12080, devices: [card] }, 'driver'],
      [{ driver: 13050, devices: [{ ...card, capability: '6.1' }] }, 'capability']
    ] as [CudaDriver, string][]) {
      driver = d
      const m = await start()
      await m.check()
      expect(m.status).toMatchObject({ obstacle, active: false, download: { state: 'idle' } })
    }
    expect(requests).toEqual([])
  })

  it('does not appear for engines without it', async () => {
    const m = await start()
    await m.check()
    expect(m.status.download.state).toBe('missing')
  })

  it('rejects changed, damaged and wrongly signed packages', async () => {
    for (const [c, error] of [
      [{ after: (r: string) => r.replace('13000', '12000') }, 'signature'],
      [{ otherPurpose: true }, 'signature'],
      [{ asset: (d: Uint8Array) => Uint8Array.from(d, (v, i) => (i === 40 ? v ^ 1 : v)) }, 'checksum']
    ] as [Change, string][]) {
      publish('1.3.0', c)
      const m = await start()
      await m.install()
      expect(m.status.download).toMatchObject({ state: 'error', error })
      expect(m.active).toBeNull()
      expect(tested).toEqual([])
    }
  })

  it('is not installed if it does not work', async () => {
    works = false
    const m = await installed()
    expect(m.status).toMatchObject({ installed: null, active: false, download: { state: 'error', error: 'self-test' } })
    expect(existsSync(join(dir, 'cuda/1.3.0'))).toBe(false)
  })

  it('is used only with the libraries it was built for', async () => {
    await installed()
    engine = '1.3.1'
    expect((await start()).active, 'unchanged libraries').not.toBeNull()
    engineWith('B')
    const m = await start()
    expect(m.active).toBeNull()
    // The component of the new engine replaces it.
    publish('1.3.1', { manifest: { requires: ['llama', 'speech'].map((f) => ({ path: `${f}/ggml-base.dll`, sha256: sha(`B ${f}`) })) } })
    await m.install()
    expect(m.status).toMatchObject({ installed: '1.3.1', active: true })
    await start()
    expect(existsSync(join(dir, 'cuda/1.3.0'))).toBe(false)
  })

  it('is not offered for other libraries', async () => {
    publish()
    engineWith('B')
    const m = await start()
    await m.check()
    expect(m.status.download.state).toBe('missing')
  })

  it('is not used if a file has been changed', async () => {
    const m = await installed()
    writeFileSync(m.active!.speech, 'something else')
    expect((await start()).active).toBeNull()
  })

  it('is turned off by repeated failures, but not by a single one', async () => {
    const m = await installed()
    m.disable()
    expect(m.active).toBeNull()
    expect(m.status.failed).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    const second = await start()
    expect(second.active).not.toBeNull()
    second.disable()
    await new Promise((r) => setTimeout(r, 50))
    const third = await start()
    expect(third.active).toBeNull()
    expect(third.status.failed).toBe(true)
    // The next driver may correct the problem.
    driver = { ...computer, driver: 13060 }
    expect((await start()).active).not.toBeNull()
  })

  it('forgets a failure after a successful session', async () => {
    let m = await installed()
    m.disable()
    await new Promise((r) => setTimeout(r, 50))
    m = await start()
    m.prove()
    m.disable()
    await new Promise((r) => setTimeout(r, 50))
    expect((await start()).active).not.toBeNull()
  })

  it('can be tested again and removed', async () => {
    const m = await installed()
    m.disable()
    works = false
    expect(await m.retry()).toBe(false)
    works = true
    expect(await m.retry()).toBe(true)
    expect(m.active).not.toBeNull()
    await m.remove()
    expect(m.status).toMatchObject({ installed: null, active: false })
    expect(existsSync(join(dir, 'cuda/1.3.0'))).toBe(false)
    expect((await start()).active).toBeNull()
  })
})

describe('requirements', () => {
  it('compiled code runs on later cards of the same generation', () => {
    expect(runsOn('8.9', CUDA_CAPABILITIES)).toBe(true)
    expect(runsOn('8.0', CUDA_CAPABILITIES)).toBe(false)
    expect(runsOn('12.1', ['12.0'])).toBe(true)
    expect(runsOn('9.0', ['8.9'])).toBe(false)
  })
  it('one suitable card is sufficient', () => {
    expect(obstacleOf({ driver: 13000, devices: [{ ...card, capability: '5.2' }, card] })).toBeNull()
    expect(obstacleOf({ driver: 13000, devices: [{ ...card, integrated: true }] })).toBe('card')
  })
  it('rejects incomplete descriptions', () => {
    publish()
    const valid = JSON.parse(Buffer.from(served['engine-v1.3.0/cuda-manifest.json']).toString()) as CudaManifest
    expect(parseCudaManifest(Buffer.from(JSON.stringify(valid))).version).toBe('1.3.0')
    for (const change of [{ kind: 'engine' }, { requires: [] }, { files: valid.files.slice(1) }, { files: [{ ...valid.files[0], path: '../x.dll' }, ...valid.files] }, { minimumDriver: 0 }]) {
      expect(() => parseCudaManifest(Buffer.from(JSON.stringify({ ...valid, ...change })))).toThrow()
    }
  })
})
