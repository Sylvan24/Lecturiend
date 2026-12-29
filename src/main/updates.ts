import { existsSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppUpdate, AppUpdateError } from '../shared/update'
import { compareVersions, newestVersion } from '../shared/version'
import { listReleases, patiently, sha256, type EngineOptions } from './engines'
import { APP_MANIFEST, APP_SIGNATURE, APP_TAG, appPayload, parseAppManifest, signedBy, type AppManifest } from './manifest'

const STALL_MS = 30_000
const QUERY_MS = 15_000
const RETRIES = 4
/** Space that must remain free after the download. */
const SPARE_BYTES = 200e6
/** Name of the file that records a started installation. */
const STARTED = 'started'

export interface UpdateOptions {
  /** Folder for downloaded installers, one subfolder per version. Contains no user data. */
  dir: string
  version: string
  platform: string
  architecture: string
  windows: string
  keys: string[]
  /** Address of the release list, and the only prefix from which files may be downloaded. */
  releases: string
  assets: string
  fetch: EngineOptions['fetch']
  /** Folder of the installed application. */
  installed: string
  /** Starts the verified installer, which waits for the end of the application. */
  launch(installer: string): Promise<void>
  /** Delay before the first retry of a download; shorter in tests. */
  retryMs?: number
  log(what: unknown): void
  onChange(u: AppUpdate): void
}

class Failure extends Error {
  constructor(
    readonly kind: AppUpdateError,
    detail = kind as string
  ) {
    super(detail)
  }
}

const full = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOSPC'
const kindOf = (e: unknown): AppUpdateError => (full(e) ? 'disk-full' : e instanceof Failure ? e.kind : 'failed')

/**
 * Updates the application from its published releases.
 *
 * The installer is used only if a manifest signed with the release key describes exactly this file. The checksums in the
 * same release are not sufficient, because whoever replaces the installer can replace them as well. Nothing is installed
 * without a request by the user, and the installer does not touch the data folder or the settings.
 */
export class AppUpdater {
  private update: AppUpdate = { state: 'idle' }
  private manifest: AppManifest | null = null
  private abort: AbortController | null = null

  constructor(private readonly opt: UpdateOptions) {}

  get status(): AppUpdate {
    return this.update
  }

  private show(u: AppUpdate): void {
    this.update = u
    this.opt.onChange(u)
  }

  private get shown(): Pick<AppUpdate, 'version' | 'size' | 'notes'> {
    const m = this.manifest
    return m ? { version: m.version, size: m.size, notes: m.releaseNotes } : {}
  }

  private folder(version: string): string {
    return join(this.opt.dir, version)
  }

  /** Offers an update downloaded earlier again and removes those that have been installed. */
  async boot(): Promise<void> {
    if (!existsSync(this.opt.dir)) return
    try {
      // The newest one is examined last and remains.
      for (const version of (await readdir(this.opt.dir)).sort(compareVersions)) {
        const dir = this.folder(version)
        if (!/^\d+\.\d+\.\d+/.test(version) || compareVersions(version, this.opt.version) <= 0) {
          await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
          continue
        }
        try {
          this.manifest = this.accept(await readFile(join(dir, APP_MANIFEST)), await readFile(join(dir, APP_SIGNATURE), 'utf8'), version)
        } catch (e) {
          this.opt.log(`update ${version}: ${(e as Error).message}`)
          await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
          continue
        }
        const { assetName, size } = this.manifest
        const have = async (name: string): Promise<number> => (await stat(join(dir, name)).catch(() => null))?.size ?? 0
        if ((await have(assetName)) !== size) this.show({ state: 'available', progress: (await have(assetName + '.part')) / size, ...this.shown })
        // The installer was started, but this is still the old version.
        else if (existsSync(join(dir, STARTED))) this.show({ state: 'error', error: 'not-installed', ...this.shown })
        else this.show({ state: 'ready', ...this.shown })
      }
    } catch (e) {
      this.opt.log(e)
    }
  }

  private accept(raw: Buffer, signature: string, version: string): AppManifest {
    if (!signedBy(appPayload(raw), signature, this.opt.keys)) throw new Failure('signature')
    let m: AppManifest
    try {
      m = parseAppManifest(raw)
    } catch {
      throw new Failure('manifest')
    }
    // Prevents an older signed manifest from being offered under a newer tag.
    if (m.version !== version) throw new Failure('manifest', 'different version')
    return m
  }

  private async get(url: string): Promise<Buffer | null> {
    const r = await this.opt.fetch(url, { headers: { accept: 'application/octet-stream' }, signal: AbortSignal.timeout(QUERY_MS) }).catch((e: Error) => {
      throw new Failure('network', e.message)
    })
    if (r.status === 404) return null
    if (!r.ok) throw new Failure('network', `HTTP ${r.status}`)
    const data = Buffer.from(await r.arrayBuffer())
    if (data.length > 1e5) throw new Failure('manifest', 'too large')
    return data
  }

  /** Looks for a newer version. A downloaded one is kept unless a still newer one exists. */
  async check(): Promise<void> {
    if (this.abort || ['checking', 'installing'].includes(this.update.state)) return
    const before = this.update
    this.show({ state: 'checking' })
    try {
      const releases = await listReleases(this.opt.fetch, this.opt.releases).catch((e: Error) => {
        throw new Failure('network', e.message)
      })
      const version = newestVersion(releases, this.opt.version)
      if (!version || compareVersions(version, this.opt.version) <= 0) return this.show({ state: 'latest' })
      if (before.version === version && this.manifest && ['ready', 'available'].includes(before.state)) return this.show(before)
      const base = `${this.opt.assets}${APP_TAG}${version}/`
      const [raw, signature] = [await this.get(base + APP_MANIFEST), await this.get(base + APP_SIGNATURE)]
      const m = raw && signature && this.opt.keys.length ? this.accept(raw, signature.toString('utf8'), version) : null
      const usable =
        m !== null && m.platform === this.opt.platform && m.architecture === this.opt.architecture &&
        compareVersions(this.opt.version, m.minimumVersion) >= 0 && compareVersions(this.opt.windows, m.windows) >= 0
      if (!usable) return this.show({ state: 'manual', version })
      this.manifest = m
      const dir = this.folder(version)
      for (const old of existsSync(this.opt.dir) ? await readdir(this.opt.dir) : []) if (old !== version) await rm(this.folder(old), { recursive: true, force: true })
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, APP_MANIFEST), raw!, { flush: true })
      await writeFile(join(dir, APP_SIGNATURE), signature!, { flush: true })
      this.show({ state: 'available', ...this.shown })
    } catch (e) {
      // A missing connection does not affect a version that has already been downloaded.
      if (before.state === 'ready') return this.show(before)
      this.manifest = null
      this.fail(e)
    }
  }

  private fail(e: unknown): void {
    this.opt.log(`update: ${(e as Error).message}`)
    this.show({ state: 'error', error: kindOf(e), ...this.shown })
  }

  cancel(): void {
    this.abort?.abort()
  }

  /** Downloads and verifies the installer. An interrupted download continues where it ended. */
  async download(): Promise<void> {
    const m = this.manifest
    if (!m || this.abort || ['checking', 'installing', 'ready'].includes(this.update.state)) return
    const ac = (this.abort = new AbortController())
    const dir = this.folder(m.version)
    const target = join(dir, m.assetName)
    const part = target + '.part'
    this.show({ state: 'downloading', progress: 0, ...this.shown })
    try {
      await mkdir(dir, { recursive: true })
      await rm(join(dir, STARTED), { force: true })
      const have = (await stat(part).catch(() => null))?.size ?? 0
      const fs = await statfs(dir)
      if (fs.bavail * fs.bsize < m.size - have + SPARE_BYTES) throw new Failure('disk-full')
      for (let attempt = 0; ; attempt++) {
        try {
          await this.transfer(`${this.opt.assets}${APP_TAG}${m.version}/${m.assetName}`, part, m, ac.signal)
          break
        } catch (e) {
          if (ac.signal.aborted || attempt >= RETRIES || kindOf(e) !== 'network') throw e
          await new Promise((r) => setTimeout(r, (this.opt.retryMs ?? 2000) * 2 ** attempt))
          ac.signal.throwIfAborted()
        }
      }
      this.show({ state: 'verifying', ...this.shown })
      if ((await sha256(part)) !== m.sha256) {
        // A damaged beginning would make every continuation fail as well.
        await rm(part, { force: true })
        throw new Failure('checksum')
      }
      await patiently(() => rename(part, target))
      this.opt.log(`update ${m.version} downloaded`)
      this.show({ state: 'ready', ...this.shown })
    } catch (e) {
      if (ac.signal.aborted) this.show({ state: 'available', progress: ((await stat(part).catch(() => null))?.size ?? 0) / m.size, ...this.shown })
      else this.fail(e)
    } finally {
      this.abort = null
    }
  }

  private async transfer(url: string, part: string, m: AppManifest, cancel: AbortSignal): Promise<void> {
    let size = (await stat(part).catch(() => null))?.size ?? 0
    if (size > m.size) {
      await rm(part, { force: true })
      size = 0
    }
    if (size === m.size) return
    const stall = new AbortController()
    const watch = (): NodeJS.Timeout => setTimeout(() => stall.abort(), STALL_MS)
    let timer = watch()
    let fh: Awaited<ReturnType<typeof open>> | null = null
    try {
      const r = await this.opt.fetch(url, { headers: size ? { range: `bytes=${size}-` } : {}, signal: AbortSignal.any([cancel, stall.signal]) })
      if (!r.ok || !r.body) throw new Failure('network', `HTTP ${r.status}`)
      // A server that ignores the range sends the file from its beginning.
      const resumed = r.status === 206 && new RegExp(`^bytes ${size}-`).test(r.headers.get('content-range') ?? '')
      if (!resumed) size = 0
      fh = await open(part, resumed ? 'a' : 'w')
      let shown = 0
      for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer)
        timer = watch()
        if ((size += c.length) > m.size) throw new Failure('checksum', 'larger than declared')
        await fh.writeFile(c)
        if (performance.now() - shown > 250) {
          shown = performance.now()
          this.show({ state: 'downloading', progress: size / m.size, ...this.shown })
        }
      }
      if (size < m.size) throw new Failure('network', 'incomplete')
      await fh.sync()
    } catch (e) {
      throw e instanceof Failure || full(e) ? e : new Failure('network', (e as Error).message)
    } finally {
      clearTimeout(timer)
      await fh?.close()
    }
  }

  /** Starts the installer at the request of the user. Returns true if the application has to quit now. */
  async install(): Promise<boolean> {
    const m = this.manifest
    const ready = this.update.state === 'ready' || (this.update.state === 'error' && this.update.error === 'not-installed')
    if (!m || !ready) return false
    const path = join(this.folder(m.version), m.assetName)
    this.show({ state: 'installing', ...this.shown })
    try {
      // The file may have been changed since its download.
      if ((await stat(path)).size !== m.size || (await sha256(path)) !== m.sha256) {
        await rm(path, { force: true })
        throw new Failure('checksum')
      }
      // The installer removes the old version first, so it must not run out of space afterwards.
      const fs = await statfs(this.opt.installed)
      if (fs.bavail * fs.bsize < m.installedSize + SPARE_BYTES) throw new Failure('disk-full')
      await writeFile(join(this.folder(m.version), STARTED), '', { flush: true })
      await this.opt.launch(path)
      this.opt.log(`installation of ${m.version} started`)
      return true
    } catch (e) {
      this.fail(e)
      return false
    }
  }
}
