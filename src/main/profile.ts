import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { basisOf, createProfile, usableProfile, type Bandwidth, type GraphicsProfile, type RuntimeProfile, type SystemInfo } from '../shared/runtime'
import type { Threads } from '../shared/types'

export interface ProfileOptions {
  /** Folder of the configuration on this computer. It is never transmitted. */
  dir: string
  app: string
  /** Version of the engine in use, whose kernels influence the configuration. */
  engine(): string
  /** Number of logical processors available to the application. */
  logical(): number
  /** Runs the native helper and returns its output. */
  helper(args: string[]): Promise<string>
  /** Nothing else is computing and the computer is not on battery power. */
  idle(): boolean
  log(what: unknown): void
}

/** Time after the start until the measurement, and interval at which a busy computer is examined again. */
const MEASURE_AFTER_MS = 45_000
const MEASURE_THREADS = 8

/**
 * Runtime configuration derived from the hardware.
 *
 * The description of the computer takes a few milliseconds and is read at every start to notice changes. The configuration is
 * derived from it immediately. A short measurement of the memory bandwidth refines it once, while the computer is idle. Its
 * result is stored and not repeated until the hardware, a driver or the engine changes.
 */
export class ProfileManager {
  private profile: RuntimeProfile | null = null
  private system: SystemInfo | null = null
  private graphics: GraphicsProfile | null | undefined
  private timer: NodeJS.Timeout | undefined
  ready: Promise<void> = Promise.resolve()

  constructor(private readonly opt: ProfileOptions) {}

  private get file(): string {
    return join(this.opt.dir, 'runtime-profile.json')
  }

  get current(): RuntimeProfile {
    return (this.profile ??= createProfile(this.system, this.opt.logical(), this.versions, null))
  }

  get threads(): Threads {
    return this.current.threads
  }

  private get versions(): { app: string; engine: string } {
    return { app: this.opt.app, engine: this.opt.engine() }
  }

  /** @param engine resolves when the engine is selected */
  boot(engine: Promise<unknown>): Promise<void> {
    return (this.ready = engine.then(() => this.load()).catch((e) => this.opt.log(e)))
  }

  private async load(): Promise<void> {
    this.system = await this.describe()
    let stored: unknown = null
    if (existsSync(this.file)) {
      try {
        stored = JSON.parse(readFileSync(this.file, 'utf8'))
      } catch {
        this.opt.log('hardware configuration damaged, created again')
      }
    }
    const known = usableProfile(stored, basisOf(this.system, this.opt.logical(), this.opt.engine()))
    if (known) this.profile = known
    else await this.save(createProfile(this.system, this.opt.logical(), this.versions, null))
    if (!this.current.bandwidth) this.measureLater()
  }

  private async describe(): Promise<SystemInfo | null> {
    try {
      const s = JSON.parse(await this.opt.helper(['system'])) as SystemInfo
      return typeof s === 'object' && s !== null ? s : null
    } catch (e) {
      // The number of processors is sufficient for a usable configuration.
      this.opt.log(e)
      return null
    }
  }

  private async save(p: RuntimeProfile): Promise<void> {
    this.profile = p = { ...p, ...(this.graphics !== undefined && { graphics: this.graphics }) }
    try {
      await mkdir(this.opt.dir, { recursive: true })
      const tmp = this.file + '.tmp'
      await writeFile(tmp, JSON.stringify(p, null, 2), { flush: true })
      await rename(tmp, this.file)
    } catch (e) {
      this.opt.log(e)
    }
  }

  private measureLater(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => (this.opt.idle() ? void this.measure() : this.measureLater()), MEASURE_AFTER_MS)
    this.timer.unref()
  }

  /** Measures the memory bandwidth, which takes about one second. */
  private async measure(): Promise<void> {
    const { topology, unsuitable } = this.current
    try {
      const b = JSON.parse(await this.opt.helper(['bandwidth', String(Math.min(MEASURE_THREADS, topology.fast + topology.slow))])) as Bandwidth
      if (this.opt.idle()) await this.save(createProfile(this.system, this.opt.logical(), this.versions, b, unsuitable))
      // Another program or a lecture has distorted the result.
      else this.measureLater()
    } catch (e) {
      this.opt.log(e)
    }
  }

  /** Records the graphics card after it has been examined. */
  async setGraphics(g: GraphicsProfile | null): Promise<void> {
    await this.ready
    this.graphics = g
    if (JSON.stringify(this.current.graphics) !== JSON.stringify(g)) await this.save(this.current)
  }

  /** A lecture on the processor could not keep up. */
  async unsuitable(): Promise<void> {
    if (!this.current.unsuitable) await this.save(createProfile(this.system, this.opt.logical(), this.versions, this.current.bandwidth, true))
  }

  /** Discards the configuration, examines the computer and measures again at the request of the user. */
  async renew(): Promise<RuntimeProfile> {
    clearTimeout(this.timer)
    await rm(this.file, { force: true })
    this.system = await this.describe()
    await this.save(createProfile(this.system, this.opt.logical(), this.versions, null))
    if (this.opt.idle()) await this.measure()
    else this.measureLater()
    return this.current
  }

  stop(): void {
    clearTimeout(this.timer)
  }
}
