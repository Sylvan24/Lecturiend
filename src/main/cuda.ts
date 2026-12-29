import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { obstacleOf, type CudaDownload, type CudaDriver, type CudaLibraries, type CudaStatus } from '../shared/cuda'
import { download, extract, Failure, full, getSmall, patiently, sha256, SMALL, SPARE_BYTES, type EngineOptions } from './engines'
import { CUDA_INTERFACE, CUDA_LIBRARIES, CUDA_MANIFEST, CUDA_SIGNATURE, cudaPayload, ENGINE_TAG, parseCudaManifest, signedBy, type CudaManifest } from './manifest'

/** Folders of the engine in use. */
export interface EngineFolders {
  version: string
  llama: string
  speech: string
}

export interface CudaOptions {
  /** Folder that contains one subfolder per version. */
  dir: string
  platform: string
  architecture: string
  keys: string[]
  assets: string
  fetch: EngineOptions['fetch']
  engine(): EngineFolders
  /** Queries the graphics driver. */
  driver(): Promise<CudaDriver>
  /** Computes with the libraries. Rejects if they do not work. */
  test(l: CudaLibraries): Promise<void>
  log(what: unknown): void
  onChange(s: CudaStatus): void
}

interface State {
  version: string | null
  /** Version and driver with which the component failed, and the number of consecutive runs of the application with failures. */
  failed: string | null
  strikes: number
}

/**
 * A failure may have another cause, such as a lack of memory. Only the second run with a failure turns the component off
 * permanently.
 */
const STRIKES = 2

interface Offer {
  manifest: CudaManifest
  raw: Buffer
  signature: string
}

/**
 * Manages the optional CUDA libraries, which are downloaded only for computers with a suitable NVIDIA card. The folders
 * of the engines are never modified: the libraries stay in their own folder and are passed to the processes by path. They
 * are used only with exactly the ggml libraries for which they were built. In all other cases the engine continues to
 * use Vulkan or the processor.
 */
export class CudaManager {
  private state: State = { version: null, failed: null, strikes: 0 }
  /** Turned off until the application is restarted. */
  private off = false
  private found: CudaDriver = { driver: null, devices: [] }
  private libraries: CudaLibraries | null = null
  private download: CudaDownload = { state: 'idle' }
  private offer: Offer | null = null
  private abort: AbortController | null = null
  ready: Promise<void> = Promise.resolve()

  constructor(private readonly opt: CudaOptions) {}

  /** The libraries for the engine in use, or null if CUDA is not to be used. */
  get active(): CudaLibraries | null {
    return this.failed || this.off ? null : this.libraries
  }

  get driver(): CudaDriver {
    return this.found
  }

  get status(): CudaStatus {
    const card = this.found.devices.find((d) => !d.integrated)
    return { card: card?.name ?? null, obstacle: obstacleOf(this.found), installed: this.state.version, active: this.active !== null, failed: this.failed || this.off, download: this.download }
  }

  private get signatureOfFailure(): string {
    return `${this.state.version} ${this.found.driver}`
  }

  private get failed(): boolean {
    return this.state.version !== null && this.state.failed === this.signatureOfFailure
  }

  private show(d: CudaDownload = this.download): void {
    this.download = d
    this.opt.onChange(this.status)
  }

  // ---- state --------------------------------------------------------------

  private get file(): string {
    return join(this.opt.dir, 'active.json')
  }

  private async load(): Promise<void> {
    try {
      const s = JSON.parse(await readFile(this.file, 'utf8')) as Partial<State>
      this.state = {
        version: typeof s.version === 'string' && /^\d+\.\d+\.\d+[\w.-]*$/.test(s.version) ? s.version : null,
        failed: typeof s.failed === 'string' ? s.failed : null,
        strikes: typeof s.strikes === 'number' && s.strikes > 0 ? s.strikes : 0
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.opt.log(e)
    }
  }

  private saving: Promise<void> = Promise.resolve()

  private save(change: Partial<State>): Promise<void> {
    this.state = { ...this.state, ...change }
    return (this.saving = this.saving.catch(() => {}).then(async () => {
      await mkdir(this.opt.dir, { recursive: true })
      const tmp = this.file + '.tmp'
      await writeFile(tmp, JSON.stringify(this.state, null, 2), { flush: true })
      await patiently(() => rename(tmp, this.file))
    }))
  }

  /** Selects the installed component for the engine in use. Called at the start and after the engine has changed. */
  boot(engine: Promise<void> = Promise.resolve()): Promise<void> {
    this.ready = engine
      .then(async () => {
        await this.load()
        this.found = await this.opt.driver().catch((e) => (this.opt.log(e), { driver: null, devices: [] }))
        this.libraries = null
        const { version } = this.state
        if (version && !obstacleOf(this.found)) {
          this.libraries = await this.examine(version).catch((e: Error) => {
            this.opt.log(`cuda ${version}: ${e.message}`)
            return null
          })
        }
        if (this.libraries) await this.clean()
      })
      .catch((e) => this.opt.log(e))
      .then(() => this.show())
    return this.ready
  }

  /** Verifies an installed component: signature, suitability for the engine and the computer, and all files. */
  private async examine(version: string): Promise<CudaLibraries> {
    const dir = join(this.opt.dir, version)
    const raw = await readFile(join(dir, CUDA_MANIFEST))
    const m = this.verified(raw, await readFile(join(dir, CUDA_SIGNATURE), 'utf8'))
    if (m.version !== version) throw new Failure('manifest', 'different version')
    const reason = await this.unsuitable(m)
    if (reason) throw new Failure('manifest', `unsuitable: ${reason}`)
    await Promise.all(m.files.map(async (f) => {
      const path = join(dir, f.path)
      if ((await stat(path)).size !== f.size || (await sha256(path)) !== f.sha256) throw new Failure('content', `damaged file ${f.path}`)
    }))
    return this.librariesIn(dir)
  }

  private librariesIn(dir: string): CudaLibraries {
    return { speech: join(dir, CUDA_LIBRARIES.speech), llama: join(dir, CUDA_LIBRARIES.llama) }
  }

  private verified(raw: Buffer, signature: string): CudaManifest {
    if (!signedBy(cudaPayload(raw), signature, this.opt.keys)) throw new Failure('signature')
    try {
      return parseCudaManifest(raw)
    } catch {
      throw new Failure('manifest')
    }
  }

  /** Reason why a component cannot be used with this computer and the engine in use, or null. */
  private async unsuitable(m: CudaManifest): Promise<string | null> {
    if (m.platform !== this.opt.platform || m.architecture !== this.opt.architecture) return 'platform'
    if (m.interfaceVersion !== CUDA_INTERFACE) return 'interface'
    const obstacle = obstacleOf(this.found, { driver: m.minimumDriver, capabilities: m.capabilities })
    if (obstacle) return obstacle
    const engine = this.opt.engine()
    for (const r of m.requires) {
      const [folder, ...name] = r.path.split('/')
      if (folder !== 'llama' && folder !== 'speech') return 'engine'
      if ((await sha256(join(engine[folder], ...name)).catch(() => '')) !== r.sha256) return 'engine'
    }
    return null
  }

  private async clean(): Promise<void> {
    for (const d of await readdir(this.opt.dir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name === this.state.version || !(d.name === 'staging' || /^\d+\.\d+\.\d+/.test(d.name))) continue
      await rm(join(this.opt.dir, d.name), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch((e) => this.opt.log(e))
    }
  }

  // ---- download -----------------------------------------------------------

  /** Looks for the component of the engine in use, which is part of the same release. */
  async check(): Promise<void> {
    if (!this.opt.keys.length || this.abort || this.download.state === 'checking') return
    await this.ready
    if (obstacleOf(this.found) || this.libraries) return
    this.offer = null
    this.show({ state: 'checking' })
    try {
      const base = `${this.opt.assets}${ENGINE_TAG}${this.opt.engine().version}/`
      let raw: Buffer
      try {
        raw = await getSmall(this.opt.fetch, base + CUDA_MANIFEST, SMALL)
      } catch (e) {
        // Engines before 1.3.0 have been published without this file.
        if (e instanceof Failure && e.kind === 'manifest') return this.show({ state: 'missing' })
        throw e
      }
      const signature = (await getSmall(this.opt.fetch, base + CUDA_SIGNATURE, 1000)).toString('utf8')
      const manifest = this.verified(raw, signature)
      const reason = await this.unsuitable(manifest)
      if (reason) {
        this.opt.log(`cuda ${manifest.version} unsuitable: ${reason}`)
        return this.show({ state: 'missing' })
      }
      this.offer = { manifest, raw, signature }
      this.show({ state: 'available', version: manifest.version, size: manifest.size })
    } catch (e) {
      this.fail(e)
    }
  }

  private fail(e: unknown): void {
    this.opt.log(`cuda: ${(e as Error).message}`)
    const { version, size } = this.download
    this.show({ state: 'error', version, size, error: full(e) ? 'disk-full' : e instanceof Failure ? e.kind : 'failed' })
  }

  cancel(): void {
    this.abort?.abort(new Failure('cancelled'))
  }

  /** Downloads, verifies and tests the component. It is used from the next session on. */
  async install(): Promise<void> {
    if (!this.offer) await this.check()
    const { offer } = this
    if (!offer || this.abort) return
    const ac = (this.abort = new AbortController())
    const { manifest: m, raw, signature } = offer
    const staging = join(this.opt.dir, 'staging')
    const shown = { version: m.version, size: m.size }
    const remove = (dir: string): Promise<void> => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    this.show({ state: 'downloading', progress: 0, ...shown })
    try {
      await remove(staging)
      await mkdir(staging, { recursive: true })
      const fs = await statfs(staging)
      if (fs.bavail * fs.bsize < m.size + m.files.reduce((a, f) => a + f.size, 0) + SPARE_BYTES) throw new Failure('disk-full')
      const zip = join(staging, 'package.zip')
      await download(this.opt.fetch, `${this.opt.assets}${ENGINE_TAG}${this.opt.engine().version}/${m.assetName}`, zip, m, ac.signal, (progress) => this.show({ state: 'downloading', progress, ...shown }))
      this.show({ state: 'verifying', ...shown })
      const dir = join(staging, m.version)
      await extract(zip, dir, m.files)
      await rm(zip, { force: true })
      await writeFile(join(dir, CUDA_MANIFEST), raw, { flush: true })
      await writeFile(join(dir, CUDA_SIGNATURE), signature, { flush: true })
      ac.signal.throwIfAborted()
      await this.opt.test(this.librariesIn(dir)).catch((e: Error) => {
        throw new Failure('self-test', e.message)
      })
      ac.signal.throwIfAborted()
      const target = join(this.opt.dir, m.version)
      await remove(target)
      await patiently(() => rename(dir, target))
      await this.save({ version: m.version, failed: null, strikes: 0 })
      this.off = false
      this.libraries = this.librariesIn(target)
      this.offer = null
      this.opt.log(`cuda ${m.version} installed`)
      this.show({ state: 'idle' })
    } catch (e) {
      if (ac.signal.aborted) this.show({ state: 'available', ...shown })
      else this.fail(e)
    } finally {
      this.abort = null
      await remove(staging).catch(() => {})
    }
  }

  // ---- use ----------------------------------------------------------------

  /** Called after repeated failures with CUDA. The following sessions use Vulkan. */
  disable(): void {
    if (!this.active) return
    this.off = true
    const strikes = this.state.strikes + 1
    this.opt.log(`cuda ${this.state.version} turned off after failures (${strikes})`)
    void this.save({ strikes, ...(strikes >= STRIKES && { failed: this.signatureOfFailure }) }).catch((e) => this.opt.log(e))
    this.show()
  }

  /** Called after a session that used CUDA without failure. */
  prove(): void {
    if (this.active && this.state.strikes) void this.save({ strikes: 0 }).catch((e) => this.opt.log(e))
  }

  /** Tests a component that was turned off, and uses it again if it works. */
  async retry(): Promise<boolean> {
    if (!(this.failed || this.off) || !this.libraries) return this.active !== null
    const { libraries } = this
    this.show({ state: 'verifying', version: this.state.version ?? undefined })
    const ok = await this.opt.test(libraries).then(() => true, (e: Error) => (this.opt.log(`cuda: ${e.message}`), false))
    if (ok) {
      this.off = false
      await this.save({ failed: null, strikes: 0 }).catch((e) => this.opt.log(e))
    }
    this.show(ok ? { state: 'idle' } : { state: 'error', error: 'self-test' })
    return ok
  }

  /** Removes the component. Must not be called while a process uses it. */
  async remove(): Promise<void> {
    if (this.abort) return
    const { version } = this.state
    this.libraries = this.offer = null
    await this.save({ version: null, failed: null, strikes: 0 })
    this.off = false
    if (version) await patiently(() => rm(join(this.opt.dir, version), { recursive: true, force: true }))
    this.show({ state: 'idle' })
  }
}
