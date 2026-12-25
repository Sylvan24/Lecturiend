/** Counter values of one moment, as printed by `lecturiend-helper energy`. Null = not available on this computer. */
export interface PowerSample {
  /** Monotonic time in ms. */
  t: number
  /** Energy of the processor package in joules since an arbitrary start. */
  cpu: number | null
  /** Energy of the graphics card in joules since the driver was loaded. */
  gpu: number | null
  /** Present power of cards without an energy counter, in watts. */
  gpuW: number | null
  /** Discharge rate of the battery, in watts; covers the whole computer. */
  battery: number | null
  /** Computing time of all processes and of this application, in core seconds since an arbitrary start. */
  busy?: number | null
  own?: number | null
}

type Component = 'cpu' | 'gpu'

export interface PowerReading {
  /**
   * measuring: no complete interval yet. unsupported: this computer reports neither processor nor graphics power.
   */
  state: 'measuring' | 'ready' | 'unsupported'
  /** Measured power of the whole component, regardless of the program that causes it. */
  cpuW: number | null
  gpuW: number | null
  batteryW: number | null
  /** Processor and graphics power before the session, or null if it could not be measured. */
  baselineW: number | null
  /** Estimated additional power during the session: measured power minus baseline. */
  extraW: number | null
  /** Components covered by the estimate. */
  covers: Component[]
  /** Average of the estimated additional power and its energy in this session. */
  sessionW: number | null
  sessionWh: number | null
  /** The session has started. */
  session: boolean
}

/** The value displayed in the title bar, with a label that names exactly what it covers. */
export function headline(r: PowerReading): { label: 'powerExtra' | 'powerTotal' | 'powerCpu' | 'powerGpu' | 'powerBattery' | 'powerMeasuring'; watts: number | null } {
  if (r.extraW !== null) return { label: 'powerExtra', watts: r.extraW }
  if (r.cpuW !== null && r.gpuW !== null) return { label: 'powerTotal', watts: r.cpuW + r.gpuW }
  if (r.cpuW !== null) return { label: 'powerCpu', watts: r.cpuW }
  if (r.gpuW !== null) return { label: 'powerGpu', watts: r.gpuW }
  return r.batteryW !== null ? { label: 'powerBattery', watts: r.batteryW } : { label: 'powerMeasuring', watts: null }
}

/** Idle samples required for a baseline, and the number of recent ones it is based on. */
const BASELINE_MIN = 5
const BASELINE_MAX = 30
/** Older idle samples, for example from before the window was minimized, do not describe the present state. */
const BASELINE_AGE_MS = 10 * 60_000
/**
 * The baseline of a session also serves the next one if that starts within BASELINE_AGE_MS after its end, before enough
 * new idle samples exist. Beyond this total age it is discarded in any case.
 */
const REUSE_MS = 4 * 3_600_000
/** Samples ignored after the start of the measurement. */
const SETTLE = 2
/** Models are released and clock rates decrease only some time after a computation. */
const COOL_MS = 15_000
/** Shorter work outside a session, such as the search for an installed engine at startup, does not raise the clock rates. */
const BRIEF_MS = 1000
/** Measuring time included in the displayed value; a single interval fluctuates by several watts. */
const SMOOTH = 3
/** A longer interval contains system sleep or a restart of the measuring process and is discarded. */
const GAP_FACTOR = 4
/** Implausible values result from counter overflows. */
const MAX_W = 2000
/** Increase of the computing time of other programs, in cores, that is regarded as normal fluctuation. */
const OTHERS_CORES = 0.5

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2
}

interface Values {
  cpu: number | null
  gpu: number | null
  /** Average number of cores used by other programs and by this application. */
  others: number | null
  own: number | null
}
interface Interval extends Values {
  ms: number
}
interface IdleSample extends Values {
  /** Time of day in ms, because the clock of the measuring process has no relation to the present time. */
  at: number
}
type Baseline = Pick<IdleSample, 'cpu' | 'gpu' | 'others' | 'at'>

/**
 * Derives power and energy from counter readings.
 *
 * No Windows interface reports the consumption of a single program without administrator rights. The share of Lecturiend
 * is therefore estimated as the increase of processor and graphics power over the idle state before the session. If
 * other programs require considerably more computing time than in the idle state, their share of the increase of the
 * processor is deducted. A changed graphics load of other programs cannot be distinguished.
 */
export class PowerMeter {
  private last: PowerSample | null = null
  private recent: Interval[] = []
  private idle: IdleSample[] = []
  private base: Baseline | null = null
  /** Baseline of the running session for the other power source, mains or battery. */
  private parked: Baseline | null = null
  /** Baseline of the last session and the time until which another one may use it. */
  private reusable: { base: Baseline; until: number } | null = null
  /** Work of the application outside a session, such as the test of an engine. Its power is not idle power. */
  private working = 0
  private workingSince = 0
  private coolUntil = 0
  private battery: number | null = null
  private session = false
  private paused = false
  private joules = 0
  private seconds = 0
  /** Number of samples since the measuring process was started. */
  private seen = 0
  private skip = SETTLE

  /**
   * @param cardSleeps The graphics card is switched off by Windows while unused. It is not read before the session,
   * because reading would wake it, and its idle power counts as zero.
   */
  constructor(private cardSleeps = false) {}

  set sleepingCard(on: boolean) {
    if (on === this.cardSleeps) return
    this.cardSleeps = on
    this.idle = []
    this.reusable = this.base = this.parked = null
  }

  /** Starts a session. The baseline is the median of the preceding idle samples, or else that of the last session. */
  begin(): void {
    this.base = this.measured() ?? this.reused
    this.parked = null
    this.session = true
    this.paused = false
    this.joules = this.seconds = 0
    this.recent = []
  }

  end(): void {
    if (!this.session) return
    if (this.base) this.reusable = { base: this.base, until: Date.now() + BASELINE_AGE_MS }
    this.session = false
    this.recent = []
    this.idle = []
    this.coolUntil = Date.now() + COOL_MS
  }

  /** The application computes outside a session, or has finished doing so. */
  work(on: boolean): void {
    if (on && !this.working) this.workingSince = Date.now()
    this.working = Math.max(0, this.working + (on ? 1 : -1))
    if (!this.working && Date.now() - this.workingSince > BRIEF_MS) this.coolUntil = Date.now() + COOL_MS
  }

  /**
   * The computer changed between mains and battery. Windows then uses other clock rates and another brightness, so
   * earlier values must not be compared with later ones. The averages of a running session keep what was measured.
   */
  switched(): void {
    ;[this.base, this.parked] = [this.parked, this.base]
    this.reusable = null
    this.discardIdle()
  }

  /** The computer woke up. Its first seconds are not representative of the idle state. */
  woke(): void {
    this.discardIdle()
  }

  private discardIdle(): void {
    this.idle = []
    this.recent = []
    this.coolUntil = Date.now() + COOL_MS
  }

  private get reused(): Baseline | null {
    const r = this.reusable
    return r && Date.now() < r.until && Date.now() - r.base.at < REUSE_MS ? r.base : null
  }

  private measured(): Baseline | null {
    const samples = this.recentIdle
    const of = (k: 'cpu' | 'gpu' | 'others'): number | null => {
      const v = samples.map((x) => x[k]).filter((x): x is number => x !== null)
      return v.length >= BASELINE_MIN ? median(v) : null
    }
    const cpu = of('cpu')
    const gpu = this.cardSleeps ? 0 : of('gpu')
    return cpu === null && (gpu === null || this.cardSleeps) ? null : { cpu, gpu, others: of('others'), at: samples[samples.length - 1].at }
  }

  private get recentIdle(): IdleSample[] {
    return this.idle.filter((x) => Date.now() - x.at < BASELINE_AGE_MS)
  }

  /** More idle samples are required before a session can be compared with them. */
  get needsBaseline(): boolean {
    return !this.session && !this.working && !this.reused && this.recentIdle.length < BASELINE_MIN
  }

  pause(on: boolean): void {
    this.paused = on
  }

  /** The measuring process was restarted, so counters must not be compared with earlier ones. */
  reset(): void {
    this.last = null
    this.recent = []
    this.seen = 0
    this.skip = SETTLE
  }

  add(s: PowerSample, intervalMs: number): void {
    const { last } = this
    this.last = s
    this.battery = s.battery
    this.seen++
    if (!last) return
    const ms = s.t - last.t
    if (ms <= 0 || ms > intervalMs * GAP_FACTOR + 2000) {
      this.recent = []
      return
    }
    // A shorter interval, caused by a command to the measuring process, is too coarse for the counters.
    if (ms < 200) return void (this.last = last)
    const rate = (a: number | null | undefined, b: number | null | undefined): number | null => {
      if (typeof a !== 'number' || typeof b !== 'number') return null
      const w = ((b - a) * 1000) / ms
      return w >= 0 && w <= MAX_W ? w : null
    }
    const own = rate(last.own, s.own)
    const busy = rate(last.busy, s.busy)
    const v: Interval = { ms, cpu: rate(last.cpu, s.cpu), gpu: rate(last.gpu, s.gpu) ?? s.gpuW, own, others: own === null || busy === null ? null : Math.max(0, busy - own) }
    this.recent = [...this.recent, v].slice(-SMOOTH)
    if (!this.session) {
      if (this.skip > 0) this.skip--
      else if (!this.working && Date.now() >= this.coolUntil) this.idle = [...this.idle, { ...v, at: Date.now() }].slice(-BASELINE_MAX)
    } else if (!this.paused) {
      const extra = this.extra(v)
      if (extra !== null) {
        this.joules += (extra * ms) / 1000
        this.seconds += ms / 1000
      }
    }
  }

  private covered(v: Values): Component[] {
    return (['cpu', 'gpu'] as const).filter((k) => v[k] !== null && this.base !== null && this.base[k] !== null)
  }

  /**
   * Increase over the baseline. Components without a baseline are excluded instead of being counted completely. The
   * result may be slightly negative and is limited only for display, because the errors cancel out in the sum.
   */
  private extra(v: Values): number | null {
    const parts = this.covered(v).map((k) => {
      const more = v[k]! - this.base![k]!
      return k === 'cpu' && more > 0 ? more * this.share(v) : more
    })
    return parts.length ? parts.reduce((a, b) => a + b, 0) : null
  }

  /** Share of this application in the additional computing time. */
  private share(v: Values): number {
    const before = this.base!.others
    if (v.own === null || v.others === null || before === null) return 1
    const more = v.others - before - OTHERS_CORES
    return more > 0 ? v.own / (v.own + more) : 1
  }

  get reading(): PowerReading {
    // Intervals differ in length, so each one counts according to its duration.
    const of = (k: keyof Values): number | null => {
      const v = this.recent.filter((x) => x[k] !== null)
      return v.length ? v.reduce((a, x) => a + x[k]! * x.ms, 0) / v.reduce((a, x) => a + x.ms, 0) : null
    }
    const now: Values = { cpu: of('cpu'), gpu: of('gpu'), own: of('own'), others: of('others') }
    const none = now.cpu === null && now.gpu === null
    const extraW = this.session ? this.extra(now) : null
    const base = this.session ? this.base : null
    const enough = this.session && this.seconds >= 5
    return {
      state: !none ? 'ready' : this.seen > 3 && this.last?.cpu === null && this.last.gpu === null && this.last.gpuW === null ? 'unsupported' : 'measuring',
      cpuW: now.cpu,
      gpuW: now.gpu,
      batteryW: this.battery,
      baselineW: base ? (base.cpu ?? 0) + (base.gpu ?? 0) : null,
      extraW: extraW === null ? null : Math.max(0, extraW),
      covers: extraW === null ? [] : this.covered(now),
      sessionW: enough ? Math.max(0, this.joules / this.seconds) : null,
      sessionWh: enough ? Math.max(0, this.joules) / 3600 : null,
      session: this.session
    }
  }
}
