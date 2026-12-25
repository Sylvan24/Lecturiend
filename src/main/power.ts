import { powerMonitor } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { PowerMeter, type PowerReading, type PowerSample } from '../shared/power'
import { log } from './log'

/** Sampling interval during a session and while idle. */
const ACTIVE_MS = 2000
const IDLE_MS = 3000
/** Interval until a baseline exists, because a lecture may start soon after the application. */
const BASELINE_MS = 1000
const RESTART_MS = 30_000
const RESTARTS = 3

interface Options {
  helper: string
  /** UUID of the card that runs the models, or null without one. */
  card(): Promise<string | null>
  push(r: PowerReading | null): void
}

/**
 * Reads the energy counters through a resident helper process and publishes power values. The process exists only while
 * its values are used: during a session, or while the main window is visible.
 */
export class PowerMonitor {
  private child: ChildProcess | null = null
  private readonly meter = new PowerMeter()
  private starting = false
  private enabled = false
  private visible = false
  private locked = false
  private session = false
  private usesCard = false
  private restarts = 0
  private retry: NodeJS.Timeout | undefined
  private cardSleeps = false

  constructor(private readonly opt: Options) {
    let source: string | null = null
    for (const e of ['on-battery', 'on-ac'] as const) {
      powerMonitor.on(e as 'on-ac', () => {
        // A repeated event must not exchange the baselines.
        if (e !== source) this.meter.switched()
        source = e
      })
    }
    powerMonitor.on('resume', () => this.meter.woke())
    for (const [e, locked] of [['lock-screen', true], ['unlock-screen', false]] as const) {
      powerMonitor.on(e as 'lock-screen', () => {
        this.locked = locked
        this.update()
      })
    }
  }

  /** Values are required for a session, or for the display and as the baseline of the next session. */
  private get wanted(): boolean {
    return this.enabled && (this.session || (this.visible && !this.locked))
  }

  /** Marks computations outside a session, whose power must not be regarded as idle power. */
  async during<T>(f: Promise<T>): Promise<T> {
    this.meter.work(true)
    try {
      return await f
    } finally {
      this.meter.work(false)
      this.command()
    }
  }

  get reading(): PowerReading | null {
    return this.child ? this.meter.reading : null
  }

  enable(on: boolean): void {
    this.enabled = on
    this.restarts = 0
    this.update()
  }

  /** Values are not displayed while the window is hidden or minimized. */
  show(visible: boolean): void {
    this.visible = visible
    this.update()
    if (visible && this.child) this.opt.push(this.meter.reading)
  }

  begin(): void {
    this.session = true
    this.meter.begin()
    this.update()
  }

  /** Whether the models run on the graphics card, which is then active in any case. */
  card(used: boolean): void {
    this.usesCard = used
    this.command()
  }

  pause(on: boolean): void {
    this.meter.pause(on)
  }

  end(): void {
    this.session = this.usesCard = false
    this.meter.end()
    this.update()
  }

  stop(): void {
    this.enabled = false
    this.update()
  }

  private get interval(): number {
    return this.session ? ACTIVE_MS : this.meter.needsBaseline ? BASELINE_MS : IDLE_MS
  }

  private update(): void {
    const { wanted } = this
    if (wanted && !this.child && !this.starting && this.restarts <= RESTARTS) void this.launch()
    else if (!wanted && this.child) this.drop()
    else this.command()
    if (!wanted) this.opt.push(null)
  }

  private drop(): void {
    clearTimeout(this.retry)
    const c = this.child
    this.child = null
    this.meter.reset()
    c?.stdin?.end()
    if (c) setTimeout(() => c.exitCode === null && c.kill(), 1000).unref()
  }

  /** A card that Windows switches off is read only while the models use it; reading would keep it awake. */
  private command(): void {
    const read = !this.cardSleeps || (this.session && this.usesCard)
    this.child?.stdin?.write(`i ${this.interval}\ng ${read ? 1 : 0}\n`)
  }

  private async launch(): Promise<void> {
    this.starting = true
    const card = await this.opt.card().catch(() => null)
    this.starting = false
    if (!this.wanted || this.child) return
    const child = spawn(this.opt.helper, ['energy', String(this.interval), ...(card ? [card] : [])], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    this.child = child
    this.meter.reset()
    child.stdin.on('error', () => {})
    let rest = ''
    child.stdout.on('data', (d: Buffer) => {
      if (this.child !== child) return
      const lines = (rest + d.toString()).split('\n')
      rest = lines.pop()!
      for (const l of lines) this.line(l)
    })
    const gone = (code: number | null): void => {
      if (this.child !== child) return
      this.child = null
      log('power', `exit ${code}`)
      this.opt.push(null)
      if (++this.restarts <= RESTARTS) this.retry = setTimeout(() => this.update(), RESTART_MS)
    }
    child.on('close', gone)
    child.on('error', () => gone(null))
  }

  private line(text: string): void {
    let v: Partial<PowerSample> & { cardMaySleep?: boolean }
    try {
      v = JSON.parse(text) as typeof v
    } catch {
      return
    }
    if (v.cardMaySleep !== undefined) {
      this.meter.sleepingCard = this.cardSleeps = v.cardMaySleep
      return this.command()
    }
    if (typeof v.t !== 'number') return
    const before = this.interval
    this.meter.add({ t: v.t, cpu: v.cpu ?? null, gpu: v.gpu ?? null, gpuW: v.gpuW ?? null, battery: v.battery ?? null, busy: v.busy, own: v.own }, before)
    if (this.interval !== before) this.command()
    if (this.visible) this.opt.push(this.meter.reading)
  }
}
