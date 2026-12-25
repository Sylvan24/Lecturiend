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
}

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
  /** Average of the estimated additional power and its energy in this session. */
  sessionW: number | null
  sessionWh: number | null
  /** The session has started. */
  session: boolean
}

/** Idle samples required for a baseline, and the number of recent ones it is based on. */
const BASELINE_MIN = 5
const BASELINE_MAX = 30
/** Older idle samples, for example from before the window was minimized, do not describe the present state. */
const BASELINE_AGE_MS = 10 * 60_000
/** Samples ignored after the start of the measurement or the end of a session, while models are loaded or released. */
const SETTLE = 2
/** Samples included in the displayed value; a single one fluctuates by several watts. */
const SMOOTH = 3
/** A longer interval contains system sleep or a restart of the measuring process and is discarded. */
const GAP_FACTOR = 4
/** Implausible values result from counter overflows. */
const MAX_W = 2000

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2
}
const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length

interface Interval {
  ms: number
  cpu: number | null
  gpu: number | null
}

interface IdleSample extends Pick<Interval, 'cpu' | 'gpu'> {
  /** Time of day in ms, because the clock of the measuring process has no relation to the present time. */
  at: number
}

/**
 * Derives power and energy from counter readings.
 *
 * No Windows interface reports the consumption of a single program without administrator rights. The share of Lecturiend
 * is therefore estimated as the increase of processor and graphics power over the idle state directly before the session.
 * Programs that start or end during the session distort this estimate.
 */
export class PowerMeter {
  private last: PowerSample | null = null
  private recent: Interval[] = []
  private idle: IdleSample[] = []
  private base: { cpu: number | null; gpu: number | null } | null = null
  private battery: number | null = null
  private session = false
  private paused = false
  private joules = 0
  private seconds = 0
  /** Whether each component has delivered a value since the measuring process was started. */
  private seen = 0
  private skip = SETTLE

  /**
   * @param cardSleeps The graphics card is switched off by Windows while unused. It is not read before the session,
   * because reading would wake it, and its idle power counts as zero.
   */
  constructor(private readonly cardSleeps = false) {}

  /** Starts a session. The baseline is the median of the preceding idle samples. */
  begin(): void {
    const of = (k: 'cpu' | 'gpu'): number | null => {
      const v = this.recentIdle.map((x) => x[k]).filter((x): x is number => x !== null)
      return v.length >= BASELINE_MIN ? median(v) : null
    }
    const cpu = of('cpu')
    const gpu = this.cardSleeps ? 0 : of('gpu')
    this.base = cpu === null && (gpu === null || this.cardSleeps) ? null : { cpu, gpu }
    this.session = true
    this.paused = false
    this.joules = this.seconds = 0
    this.recent = []
  }

  end(): void {
    this.session = false
    this.recent = []
    // The models are still being released; idle samples are collected anew.
    this.idle = []
    this.skip = SETTLE
  }

  private get recentIdle(): IdleSample[] {
    return this.idle.filter((x) => Date.now() - x.at < BASELINE_AGE_MS)
  }

  /** More idle samples are required before a session can be compared with them. */
  get needsBaseline(): boolean {
    return !this.session && this.recentIdle.length < BASELINE_MIN
  }

  pause(on: boolean): void {
    this.paused = on
  }

  /** The measuring process was restarted, so counters must not be compared with earlier ones. */
  reset(): void {
    this.last = null
    this.recent = []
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
    const watts = (a: number | null, b: number | null): number | null => {
      if (a === null || b === null) return null
      const w = ((b - a) * 1000) / ms
      return w >= 0 && w <= MAX_W ? w : null
    }
    const v: Interval = { ms, cpu: watts(last.cpu, s.cpu), gpu: watts(last.gpu, s.gpu) ?? s.gpuW }
    this.recent = [...this.recent, v].slice(-SMOOTH)
    if (!this.session) {
      if (this.skip > 0) this.skip--
      else this.idle = [...this.idle, { cpu: v.cpu, gpu: v.gpu, at: Date.now() }].slice(-BASELINE_MAX)
    }
    else if (!this.paused) {
      const extra = this.extra(v)
      if (extra !== null) {
        this.joules += (extra * ms) / 1000
        this.seconds += ms / 1000
      }
    }
  }

  /**
   * Increase over the baseline. Components without a baseline are excluded instead of being counted completely. The
   * result may be slightly negative and is limited only for display, because the errors cancel out in the sum.
   */
  private extra(v: Pick<Interval, 'cpu' | 'gpu'>): number | null {
    if (!this.base) return null
    const parts = (['cpu', 'gpu'] as const).filter((k) => v[k] !== null && this.base![k] !== null).map((k) => v[k]! - this.base![k]!)
    return parts.length ? parts.reduce((a, b) => a + b, 0) : null
  }

  get reading(): PowerReading {
    const of = (k: 'cpu' | 'gpu'): number | null => {
      const v = this.recent.map((x) => x[k]).filter((x): x is number => x !== null)
      return v.length ? mean(v) : null
    }
    const cpuW = of('cpu')
    const gpuW = of('gpu')
    const none = cpuW === null && gpuW === null
    const extraW = this.session ? this.extra({ cpu: cpuW, gpu: gpuW }) : null
    const base = this.session ? this.base : null
    return {
      state: !none ? 'ready' : this.seen > 3 && this.last?.cpu === null && this.last.gpu === null && this.last.gpuW === null ? 'unsupported' : 'measuring',
      cpuW,
      gpuW,
      batteryW: this.battery,
      baselineW: base ? (base.cpu ?? 0) + (base.gpu ?? 0) : null,
      extraW: extraW === null ? null : Math.max(0, extraW),
      sessionW: this.seconds >= 5 && this.session ? Math.max(0, this.joules / this.seconds) : null,
      sessionWh: this.seconds >= 5 && this.session ? Math.max(0, this.joules) / 3600 : null,
      session: this.session
    }
  }
}
