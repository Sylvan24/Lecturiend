import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Unzip, UnzipInflate } from 'fflate'
import type { EngineError, EngineStatus, EngineUpdate } from '../shared/engine'
import { compareVersions, engineVersions, type Release } from '../shared/version'
import { ENGINE_TAG, incompatibility, MANIFEST, parseManifest, REQUIRED, SIGNATURE, signedBy, type EngineFile, type EngineManifest, type Host } from './manifest'

/** Engine files used by the application. */
export interface Runtime {
  version: string
  source: 'bundled' | 'external'
  /** Folder of the translation programs. */
  llama: string
  /** Speech library, or undefined for the copy found by its package during development. */
  speech: string | undefined
}

interface State {
  /** External version in use, or null for the bundled engine. */
  active: string | null
  /** Last external version that worked, kept for a rollback. */
  previous: string | null
  /** Installed version that is activated at the next start. */
  pending: string | null
  /** Number of started activation attempts of the pending version. A crash during one of them is thereby detected. */
  attempts: number
  /** The active version has completed a session. */
  proven: boolean
  /** Versions that did not work on this computer. */
  failed: string[]
}
const EMPTY: State = { active: null, previous: null, pending: null, attempts: 0, proven: false, failed: [] }

const ATTEMPTS = 2
const STALL_MS = 30_000
const QUERY_MS = 15_000
export const SMALL = 1e6
/** Space that must remain free after the installation. */
export const SPARE_BYTES = 200e6
const PAGE = 100
const PAGES = 10

export interface EngineOptions {
  /** Folder that contains one subfolder per version. Independent of the data folder of the user. */
  dir: string
  bundled: Runtime
  host: Host
  keys: string[]
  /** Address of the release list, and the only prefix from which assets may be downloaded. */
  releases: string
  assets: string
  fetch(url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response>
  /** Runs the engine. `complete` includes the models and the graphics card. Rejects if it does not work. */
  test(r: Runtime, complete: boolean): Promise<void>
  log(what: unknown): void
  onChange(s: EngineStatus): void
  /** The engine in use was replaced because it did not work. */
  onRollback(): void
}

/** Verified description of an engine that can be installed. */
interface Offer {
  manifest: EngineManifest
  raw: Buffer
  signature: string
}

export class Failure extends Error {
  constructor(
    readonly kind: EngineError,
    detail = kind as string
  ) {
    super(detail)
  }
}

export const full = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOSPC'

export async function sha256(path: string): Promise<string> {
  const h = createHash('sha256')
  for await (const c of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(c as Buffer)
  return h.digest('hex')
}

/** Loaded files are released with a delay after their process has ended, and virus scanners open new ones. */
export async function patiently(f: () => Promise<void>): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await f()
    } catch (e) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
      await new Promise((r) => setTimeout(r, 250))
    }
  }
}

/** Extracts exactly the files of the manifest. Any other entry, size or content is an error. */
export async function extract(zip: string, to: string, files: EngineFile[]): Promise<void> {
  const expected = new Map(files.map((f) => [f.path, f]))
  const done = new Set<string>()
  // Decompression is synchronous. The chunks of one read operation are written before the next one starts.
  let writes: { path: string; data: Uint8Array | null; last: boolean }[] = []
  let failure: Error | null = null
  const unzip = new Unzip((entry) => {
    const f = expected.get(entry.name)
    if (!f || done.has(entry.name)) {
      failure ??= new Failure('content', 'unexpected file in the package')
      return
    }
    done.add(entry.name)
    const h = createHash('sha256')
    let size = 0
    entry.ondata = (e, data, last) => {
      if (failure) return
      size += data?.length ?? 0
      if (e) failure = new Failure('content', e.message)
      else if (size > f.size) failure = new Failure('content', 'file larger than declared')
      else {
        h.update(data)
        if (last && (size !== f.size || h.digest('hex') !== f.sha256)) failure = new Failure('content', 'file differs from the manifest')
        writes.push({ path: f.path, data, last })
      }
    }
    entry.start()
  })
  unzip.register(UnzipInflate)
  const open_ = new Map<string, Awaited<ReturnType<typeof open>>>()
  const closed = new Set<string>()
  try {
    const flush = async (): Promise<void> => {
      const batch = writes
      writes = []
      for (const w of batch) {
        let fh = open_.get(w.path)
        if (!fh) {
          const path = join(to, w.path)
          await mkdir(dirname(path), { recursive: true })
          open_.set(w.path, (fh = await open(path, 'wx')))
        }
        if (w.data?.length) await fh.writeFile(w.data)
        if (w.last) {
          await fh.sync()
          await fh.close()
          open_.delete(w.path)
          closed.add(w.path)
        }
      }
    }
    for await (const c of createReadStream(zip, { highWaterMark: 1 << 18 })) {
      try {
        unzip.push(c as Buffer, false)
      } catch (e) {
        failure ??= new Failure('content', (e as Error).message)
      }
      if (failure) throw failure
      await flush()
    }
    try {
      unzip.push(new Uint8Array(0), true)
    } catch (e) {
      failure ??= new Failure('content', (e as Error).message)
    }
    if (failure) throw failure
    await flush()
    if (closed.size !== expected.size) throw new Failure('content', 'file missing in the package')
  } finally {
    for (const fh of open_.values()) await fh.close().catch(() => {})
  }
}

/** Downloads a description or signature. */
export async function getSmall(fetch: EngineOptions['fetch'], url: string, max: number): Promise<Buffer> {
  const r = await fetch(url, { headers: { accept: 'application/octet-stream' }, signal: AbortSignal.timeout(QUERY_MS) }).catch((e: Error) => {
    throw new Failure('network', e.message)
  })
  // A release without this file is incomplete; any other status is a problem of the server.
  if (r.status === 404) throw new Failure('manifest', 'file missing in the release')
  if (!r.ok) throw new Failure('network', `HTTP ${r.status}`)
  const data = Buffer.from(await r.arrayBuffer())
  if (data.length > max) throw new Failure('manifest', 'too large')
  return data
}

/** Downloads a file whose size and checksum are known from a signed description. */
export async function download(fetch: EngineOptions['fetch'], url: string, to: string, m: { size: number; sha256: string }, cancel: AbortSignal, onProgress: (p: number) => void): Promise<void> {
  const stall = new AbortController()
  const watch = (): NodeJS.Timeout => setTimeout(() => stall.abort(new Failure('network', 'stalled')), STALL_MS)
  let timer = watch()
  const fh = await open(to, 'wx')
  try {
    const h = createHash('sha256')
    let size = 0
    let shown = 0
    try {
      const r = await fetch(url, { signal: AbortSignal.any([cancel, stall.signal]) })
      if (!r.ok || !r.body) throw new Failure('network', `HTTP ${r.status}`)
      for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer)
        timer = watch()
        if ((size += c.length) > m.size) throw new Failure('checksum', 'larger than declared')
        h.update(c)
        await fh.writeFile(c)
        if (performance.now() - shown > 250) {
          shown = performance.now()
          onProgress(size / m.size)
        }
      }
    } catch (e) {
      throw e instanceof Failure || full(e) ? e : new Failure('network', (e as Error).message)
    }
    // A connection that ends early must be reported as such, not as a damaged package.
    if (size < m.size) throw new Failure('network', 'incomplete')
    if (h.digest('hex') !== m.sha256) throw new Failure('checksum')
    await fh.sync()
  } finally {
    clearTimeout(timer)
    await fh.close()
  }
}

/**
 * Selects the engine and updates it independently of the application.
 *
 * Each version has its own folder and is never modified after its installation. The bundled engine always remains
 * available. A new version is used only after its signature, its content and a test run have been verified, and it is
 * replaced by the preceding one if it fails.
 */
export class EngineManager {
  private state: State = { ...EMPTY }
  private current: Runtime
  private update: EngineUpdate = { state: 'idle' }
  private offer: Offer | null = null
  private abort: AbortController | null = null
  /** Resolves when the engine for this run of the application is selected. */
  ready: Promise<void> = Promise.resolve()

  constructor(private readonly opt: EngineOptions) {
    this.current = opt.bundled
  }

  get runtime(): Runtime {
    return this.current
  }

  get status(): EngineStatus {
    const { bundled } = this.opt
    const external = this.current.source === 'external'
    const { previous } = this.state
    return {
      version: this.current.version,
      source: this.current.source,
      updatable: this.opt.keys.length > 0,
      rollback: !external ? null : previous ? { version: previous, source: 'external' } : { version: bundled.version, source: 'bundled' },
      update: this.update
    }
  }

  private show(u: EngineUpdate): void {
    this.update = u
    this.opt.onChange(this.status)
  }

  // ---- state --------------------------------------------------------------

  private get file(): string {
    return join(this.opt.dir, 'active.json')
  }

  private load(): void {
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<State>
      const v = (x: unknown): string | null => (typeof x === 'string' && /^\d+\.\d+\.\d+[\w.-]*$/.test(x) ? x : null)
      this.state = {
        active: v(s.active),
        previous: v(s.previous),
        pending: v(s.pending),
        attempts: Number(s.attempts) || 0,
        proven: s.proven === true,
        failed: Array.isArray(s.failed) ? s.failed.map(v).filter((x): x is string => x !== null) : []
      }
    } catch (e) {
      // Without a readable state, the bundled engine is used.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.opt.log(e)
      this.state = { ...EMPTY }
    }
  }

  private saving: Promise<void> = Promise.resolve()

  private save(change: Partial<State>): Promise<void> {
    this.state = { ...this.state, ...change }
    return (this.saving = this.saving.catch(() => {}).then(() => this.write()))
  }

  /** Replaces the state file atomically, so that a power failure leaves the old or the new one. */
  private async write(): Promise<void> {
    await mkdir(this.opt.dir, { recursive: true })
    const tmp = this.file + '.tmp'
    await writeFile(tmp, JSON.stringify(this.state, null, 2), { flush: true })
    await patiently(() => rename(tmp, this.file))
  }

  private folder(version: string): string {
    return join(this.opt.dir, version)
  }

  private runtimeAt(dir: string, version: string): Runtime {
    return { version, source: 'external', llama: join(dir, 'llama'), speech: join(dir, 'speech', 'transcribe.dll') }
  }

  /** Verifies an installed engine: signature, compatibility with this application, and the content of all files. */
  private async examine(version: string): Promise<Runtime> {
    const dir = this.folder(version)
    const raw = await readFile(join(dir, MANIFEST))
    if (!signedBy(raw, await readFile(join(dir, SIGNATURE), 'utf8'), this.opt.keys)) throw new Failure('signature')
    const m = parseManifest(raw)
    if (m.engineVersion !== version) throw new Failure('manifest', 'different version')
    const reason = incompatibility(m, this.opt.host)
    if (reason) throw new Failure('manifest', `incompatible: ${reason}`)
    await Promise.all(m.files.map(async (f) => {
      const path = join(dir, f.path)
      if ((await stat(path)).size !== f.size || (await sha256(path)) !== f.sha256) throw new Failure('content', `damaged file ${f.path}`)
    }))
    return this.runtimeAt(dir, version)
  }

  // ---- start --------------------------------------------------------------

  /** Selects the engine: the pending one after a successful test, otherwise the last one that worked. */
  boot(): Promise<void> {
    this.ready = this.select()
      .catch((e) => {
        this.opt.log(e)
        this.current = this.opt.bundled
      })
      .then(() => this.opt.onChange(this.status))
    return this.ready
  }

  private async select(): Promise<void> {
    if (!existsSync(this.opt.dir)) return
    this.load()
    let replaced = false
    const { pending } = this.state
    if (pending && compareVersions(this.opt.bundled.version, pending) >= 0) await this.save({ pending: null, attempts: 0 })
    else if (pending) {
      const ok = await this.activate(pending)
      replaced = !ok
      if (ok) {
        await this.checkPrevious()
        return this.clean()
      }
    }
    for (const version of [this.state.active, this.state.previous]) {
      if (!version || !this.state.active) break
      // An application update may contain a newer engine than the one downloaded before.
      if (compareVersions(this.opt.bundled.version, version) >= 0) {
        await this.save({ active: null, previous: null, proven: false })
        break
      }
      try {
        this.current = await this.examine(version)
        if (version !== this.state.active) await this.save({ active: version, previous: null, proven: true })
        break
      } catch (e) {
        this.opt.log(`engine ${version}: ${(e as Error).message}`)
        replaced = true
      }
    }
    if (this.current.source === 'bundled' && this.state.active) await this.save({ active: null, previous: null, proven: false })
    if (replaced) this.opt.onRollback()
    await this.checkPrevious()
    await this.clean()
  }

  /** A rollback during operation cannot wait for a verification, so the preceding version is verified at every start. */
  private async checkPrevious(): Promise<void> {
    const { previous } = this.state
    if (!previous) return
    try {
      await this.examine(previous)
    } catch (e) {
      this.opt.log(`engine ${previous}: ${(e as Error).message}`)
      await this.save({ previous: null }).catch((x) => this.opt.log(x))
    }
  }

  private async activate(version: string): Promise<boolean> {
    if (this.state.attempts >= ATTEMPTS) {
      this.opt.log(`engine ${version}: the application ended during the activation`)
      await this.reject(version)
      return false
    }
    // Written before the attempt: if the application is terminated by it, the attempt still counts.
    await this.save({ attempts: this.state.attempts + 1 })
    try {
      const r = await this.examine(version)
      await this.opt.test(r, true)
      const { active, failed } = this.state
      await this.save({ active: version, previous: active === version ? this.state.previous : active, pending: null, attempts: 0, proven: false, failed: failed.filter((x) => x !== version) })
      this.current = r
      this.opt.log(`engine ${version} activated`)
      return true
    } catch (e) {
      this.opt.log(`engine ${version}: ${(e as Error).message}`)
      await this.reject(version)
      return false
    }
  }

  private reject(version: string): Promise<void> {
    return this.save({ pending: null, attempts: 0, failed: [...this.state.failed.filter((x) => x !== version), version].slice(-10) })
  }

  /** Removes versions that are no longer needed, and the remains of interrupted updates. */
  private async clean(): Promise<void> {
    const keep = [this.state.active, this.state.previous, this.state.pending]
    for (const d of await readdir(this.opt.dir, { withFileTypes: true })) {
      if (!d.isDirectory() || keep.includes(d.name) || !(d.name === 'staging' || /^\d+\.\d+\.\d+/.test(d.name))) continue
      await rm(join(this.opt.dir, d.name), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch((e) => this.opt.log(e))
    }
  }

  // ---- update -------------------------------------------------------------

  /**
   * Looks for the newest engine that runs in this application. All newer versions are considered, because any number of
   * them may require a later application. A defective release must not hide the intact ones before it.
   */
  async check(): Promise<void> {
    if (!this.opt.keys.length || this.abort || ['checking', 'ready'].includes(this.update.state)) return
    this.show({ state: 'checking' })
    this.offer = null
    // The activation of an installed engine takes several seconds. Before its end, that engine would be offered again.
    await this.ready
    try {
      const releases = await listReleases(this.opt.fetch, this.opt.releases)
      const found = engineVersions(releases, this.opt.host.appVersion).filter((v) => compareVersions(v, this.current.version) > 0)
      let incompatible: string | undefined
      let defect: Failure | undefined
      for (const version of found) {
        let offer: Offer
        try {
          offer = await this.describe(version)
        } catch (e) {
          // Without a connection, the result would depend on the moment of its failure.
          if (!(e instanceof Failure) || e.kind === 'network') throw e
          this.opt.log(`engine ${version} rejected: ${e.message}`)
          defect ??= e
          continue
        }
        const { manifest } = offer
        const reason = incompatibility(manifest, this.opt.host)
        if (reason) {
          this.opt.log(`engine ${version} incompatible: ${reason}`)
          incompatible ??= version
          continue
        }
        this.offer = offer
        return this.show({ state: 'available', version, size: manifest.size, notes: manifest.releaseNotes, failedBefore: this.state.failed.includes(version) })
      }
      if (defect) throw defect
      this.show(incompatible ? { state: 'incompatible', version: incompatible } : { state: 'latest' })
    } catch (e) {
      this.fail(e)
    }
  }

  /** Loads and verifies the description of a published version. */
  private async describe(version: string): Promise<Offer> {
    const base = `${this.opt.assets}${ENGINE_TAG}${version}/`
    const raw = await getSmall(this.opt.fetch, base + MANIFEST, SMALL)
    const signature = (await getSmall(this.opt.fetch, base + SIGNATURE, 1000)).toString('utf8')
    if (!signedBy(raw, signature, this.opt.keys)) throw new Failure('signature')
    let manifest: EngineManifest
    try {
      manifest = parseManifest(raw)
    } catch {
      throw new Failure('manifest')
    }
    // Prevents an older signed manifest from being offered under a newer tag.
    if (manifest.engineVersion !== version) throw new Failure('manifest', 'different version')
    return { manifest, raw, signature }
  }

  private fail(e: unknown): void {
    this.opt.log(`update: ${(e as Error).message}`)
    const { version, size, notes } = this.update
    this.show({ state: 'error', version: this.offer ? version : undefined, size, notes, error: full(e) ? 'disk-full' : e instanceof Failure ? e.kind : 'failed' })
  }

  cancel(): void {
    this.abort?.abort(new Failure('cancelled'))
  }

  /** Downloads, verifies and tests the offered engine. It is activated at the next start of the application. */
  async install(): Promise<void> {
    const { offer } = this
    if (!offer || this.abort) return
    const ac = (this.abort = new AbortController())
    const { manifest: m, raw, signature } = offer
    const staging = join(this.opt.dir, 'staging')
    const shown = { version: m.engineVersion, size: m.size, notes: m.releaseNotes }
    this.show({ state: 'downloading', progress: 0, ...shown })
    try {
      await rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      await mkdir(staging, { recursive: true })
      const fs = await statfs(staging)
      if (fs.bavail * fs.bsize < m.size + m.files.reduce((a, f) => a + f.size, 0) + SPARE_BYTES) throw new Failure('disk-full')
      const zip = join(staging, 'package.zip')
      await download(this.opt.fetch, `${this.opt.assets}${ENGINE_TAG}${m.engineVersion}/${m.assetName}`, zip, m, ac.signal, (progress) => this.show({ state: 'downloading', progress, ...shown }))
      this.show({ state: 'verifying', ...shown })
      const dir = join(staging, m.engineVersion)
      await extract(zip, dir, m.files)
      await rm(zip, { force: true })
      await writeFile(join(dir, MANIFEST), raw, { flush: true })
      await writeFile(join(dir, SIGNATURE), signature, { flush: true })
      ac.signal.throwIfAborted()
      await this.opt.test(this.runtimeAt(dir, m.engineVersion), false).catch((e: Error) => {
        throw new Failure('self-test', e.message)
      })
      ac.signal.throwIfAborted()
      const target = this.folder(m.engineVersion)
      await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      await patiently(() => rename(dir, target))
      await this.save({ pending: m.engineVersion, attempts: 0 })
      this.offer = null
      this.opt.log(`engine ${m.engineVersion} installed`)
      this.show({ state: 'ready', ...shown })
    } catch (e) {
      const cancelled = ac.signal.aborted
      if (cancelled) this.show({ state: 'available', ...shown })
      else this.fail(e)
    } finally {
      this.abort = null
      await rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
    }
  }

  // ---- rollback -----------------------------------------------------------

  /** The engine in use has completed a session. Later failures are then not attributed to the update. */
  prove(): void {
    if (this.current.source === 'external' && !this.state.proven) void this.save({ proven: true }).catch((e) => this.opt.log(e))
  }

  /**
   * Called after repeated crashes. Returns true if the engine is new and was replaced by its predecessor. An engine that
   * has worked before is kept, because the cause is then more likely the computer or its driver.
   */
  demote(): boolean {
    if (this.current.source !== 'external' || this.state.proven) return false
    const { version } = this.current
    this.opt.log(`engine ${version} replaced after repeated failures`)
    this.stepBack(version)
    this.opt.onRollback()
    return true
  }

  /** Returns to the preceding engine at the request of the user. Must not be called during a session. */
  rollback(): void {
    if (this.current.source === 'external') this.stepBack(null)
  }

  private stepBack(failed: string | null): void {
    const { previous, failed: known } = this.state
    // The content was verified at the start; here its presence is sufficient.
    const usable = previous && REQUIRED.every((f) => existsSync(join(this.folder(previous), f)))
    this.current = usable ? this.runtimeAt(this.folder(previous), previous) : this.opt.bundled
    void this.save({ active: usable ? previous : null, previous: null, proven: true, failed: failed ? [...known, failed].slice(-10) : known }).catch((e) => this.opt.log(e))
    this.show(this.update.state === 'ready' ? this.update : { state: 'idle' })
  }
}

/** Reads all releases. Application and engine releases share one list, so a single page may contain only one kind. */
export async function listReleases(fetch: EngineOptions['fetch'], url: string): Promise<Release[]> {
  const all: Release[] = []
  for (let page = 1; page <= PAGES; page++) {
    const r = await fetch(`${url}?per_page=${PAGE}&page=${page}`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(QUERY_MS) }).catch((e: Error) => {
      throw new Failure('network', e.message)
    })
    if (!r.ok) throw new Failure('network', `HTTP ${r.status}`)
    const part = (await r.json()) as Release[]
    if (!Array.isArray(part)) throw new Failure('network', 'unexpected answer')
    all.push(...part)
    if (part.length < PAGE) break
  }
  return all
}
