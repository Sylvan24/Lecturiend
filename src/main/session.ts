import { app, powerMonitor, powerSaveBlocker, utilityProcess, type UtilityProcess } from 'electron'
import { existsSync } from 'node:fs'
import os from 'node:os'
import { basename, extname, join } from 'node:path'
import type { Placement } from '../shared/acceleration'
import type { Completion } from '../shared/api'
import { deviceOn, supports } from '../shared/cards'
import { model, TIERS, pickJudge, pickRefiner, pickWording } from '../shared/catalog'
import { conditionsOf, planSession, type Plan } from '../shared/plan'
import type { AudioConfig, Device, EngineCommand, EngineEvent, EngineStart, EngineState, InputStatus, Segment, Settings, Speaker, TierId } from '../shared/types'
import type { RecorderEvent } from '../engine/recorder'
import type { RecorderCommand } from '../recorder'
import { decodeMedia, type Decoding } from './decode'
import { cardOf, detectHardware, freeVramMiB } from './hardware'
import type { CudaManager } from './cuda'
import { damagedModels, isInstalled, missingFor, modelPath } from './models'
import type { EngineManager } from './engines'
import type { ProfileManager } from './profile'
import { bin } from './paths'
import { log } from './log'
import { ensureDataDirs, getSettings, saveSettings } from './settings'
import type { Store } from './store'

/** Consecutive engine failures without progress before the execution plan is changed. */
const TRIES = 2
/** Maximum number of restarts within the time window, even if every engine makes some progress. */
const CRASHES_MAX = 6
const CRASHES_WITHIN_MS = 10 * 60_000
/** Watchdog timeout of the engine, which reports every second. Loading models may take longer. */
const SILENCE_MS = 90_000
const LOADING_MS = 240_000
/** Clocks jump after system sleep, so an unresponsive process receives this grace period before it is replaced. */
const GRACE_MS = 5000
/** Watchdog timeout of the recorder, which reports several times per second. */
const RECORDER_SILENCE_MS = 15_000
/** Consecutive recorder failures without any recorded audio. */
const RECORDER_TRIES = 6
/** Closing the file is immediate unless the disk does not respond. */
const RECORDER_CLOSE_MS = 10_000
/** Maximum number of enrolled voices per session; each one adds a small computing cost. */
const MAX_KNOWN_VOICES = 6
const PROGRESS_MS = 5000
/** Maximum time a new session waits for another operation to end. */
const HOLD_MS = 30_000
/** Interval at which a session that only records checks whether recognition fits into memory. */
const MEMORY_CHECK_MS = 20_000
/** Duration for which automatic selection avoids a tier that could not keep up. The cause may have been another program. */
const AVOID_SLOW_MS = 7 * 86_400_000

/** Retains the last error output of a process for the log. */
function tailOf(proc: UtilityProcess): () => string {
  let text = ''
  proc.stderr?.on('data', (d: Buffer) => (text = (text + d.toString()).slice(-1500)))
  return () => text.trim()
}

export async function resolveTier(s: Settings): Promise<TierId> {
  return s.tier === 'auto' ? (await detectHardware()).recommended : s.tier
}

async function plan(s: Settings, models: string, batch: boolean): Promise<Plan> {
  const card = cardOf(await detectHardware())
  const tiers = Object.keys(TIERS) as TierId[]
  const measured = { card: card && { totalBytes: card.memoryTotal, freeMiB: await freeVramMiB(card) }, ramFreeBytes: os.freemem() }
  return planSession(
    conditionsOf(measured, s.srcLang, {
      chosen: s.tier === 'auto' ? null : s.tier,
      batch,
      installed: tiers.filter((t) => !missingFor(models, t).length),
      slow: tiers.filter((t) => (s.slowUntil[t] ?? 0) > Date.now())
    })
  )
}

/** The same plan with Vulkan, which every engine supports. */
function withoutCuda(s: EngineSetup): EngineSetup {
  const other = (d: Device | null): Device | null => d && { ...d, backend: 'vulkan' }
  const { stream, refine, mt } = s.devices
  return { ...s, cuda: null, devices: { stream: other(stream), refine: other(refine), mt: other(mt) } }
}

/** Development builds can read a WAV file in real time instead of a device, for UI tests. */
const testAudio = app.isPackaged ? undefined : process.env.LECTURIEND_TEST_AUDIO

const audioOf = (s: Settings): AudioConfig =>
  testAudio
    ? { kind: 'file', path: testAudio, speed: 1 }
    : { kind: s.audioKind, deviceId: s.audioKind === 'mic' ? s.micId : s.loopbackId }

const NO_INPUT: InputStatus = { device: '', fallback: false, quality: 'ok', lostMs: 0 }

type EngineSetup = Omit<EngineStart, 'startOffsetMs' | 'firstSegmentId' | 'unfinished' | 'voices'>

/**
 * Runs one session at a time with two processes that share only a file: the recorder writes the audio, and the engine
 * follows and transcribes it. If the engine fails, a new one resumes after the last saved caption.
 */
export class SessionRunner {
  sessionId: string | null = null
  /** The session is an earlier one whose transcript is being completed. */
  completing = false
  private recorder: UtilityProcess | null = null
  private engine: UtilityProcess | null = null
  private crashes: number[] = []
  /** The translator failed to start; only its part of the plan is changed. */
  private translatorFailed = false
  /** Model checksums have been verified since the application was started. */
  private checking = false
  private recorderTries = 0
  private recorderWatch: NodeJS.Timeout | undefined
  /** Data could not be saved, so the transcript must not be marked as complete. */
  private unsaved = false
  /** Audio is arriving from the device. */
  private capturing = true
  private input: InputStatus = { ...NO_INPUT }
  /** Idle engine that has finished a file and still holds its models, with the configuration it was started with. */
  private spare: { proc: UtilityProcess; key: string | null; setup: EngineSetup } | null = null
  /** Configuration key of a file, or null after a failure has changed the plan. */
  private setupKey: string | null = null
  private setup: EngineSetup | null = null
  private plan: Plan | null = null
  private audio: AudioConfig | null = null
  private recordedMs = 0
  /** Time of the last recorded audio before a recorder failure. */
  private recorderFailed: { at: number; heardMs: number } | null = null
  private levelAt = 0
  private failedAt = -1
  private failures = 0
  private gaveUp = false
  /** Waits for sufficient memory while only recording. */
  private memoryWait: NodeJS.Timeout | undefined
  private paused = false
  /** Recording has ended; the engine is processing the remainder. */
  private finishing = false
  private speech = false
  private saved = { posMs: -1, endMs: -1, at: 0, open: false }
  private aliases = new Map<number, number>()
  private known = new Map<number, string>()
  private ended: (() => void)[] = []
  private watchdog: NodeJS.Timeout | undefined
  private blocker = -1
  private decoding: Decoding | null = null
  /** Recordings waiting for transcription. */
  private queue: string[] = []
  /** A session is being started, which blocks all others. */
  private hold = false
  private closed = false

  constructor(
    private readonly store: () => Store,
    private readonly engines: Pick<EngineManager, 'ready' | 'runtime' | 'demote' | 'prove'>,
    private readonly cuda: Pick<CudaManager, 'ready' | 'active' | 'disable' | 'prove'>,
    private readonly profile: Pick<ProfileManager, 'threads' | 'unsuitable' | 'ready'>,
    private readonly push: {
      engine(e: EngineEvent): void
      session(id: string | null): void
      speakers(id: string, s: Speaker[]): void
      completion(c: Completion | null): void
      /** Work starts, is paused or ends. */
      work(w: 'begin' | 'pause' | 'resume' | 'end'): void
      /** Whether the engine being started uses the graphics card. */
      card(used: boolean): void
      /** Devices of the loaded models, or null without an engine. */
      placement(p: Placement | null): void
    }
  ) {
    for (const [event, eco] of [['on-battery', true], ['on-ac', false]] as const) {
      powerMonitor.on(event as 'on-battery', () => {
        if (!this.setup) return
        this.setup.eco = eco
        this.send({ type: 'set-eco', eco })
      })
    }
    // Audio devices do not survive system sleep. The recorder releases them beforehand, reopens them afterwards and
    // records the gap.
    powerMonitor.on('suspend', () => this.tell({ type: 'suspend' }))
    powerMonitor.on('resume', () => this.tell({ type: 'wake' }))
  }

  /** Whether a lecture is currently being recorded. */
  get recording(): boolean {
    return this.sessionId !== null && !this.completing && !this.finishing
  }

  /** State required by a page that is opened or reloaded during a session. */
  get now(): { engine: EngineState; elapsedMs: number; capturing: boolean; input: InputStatus | null; completion: Completion | null } {
    const live = this.sessionId !== null && !this.completing
    return { engine: !live ? 'idle' : this.engine || this.gaveUp || this.finishing ? this.state : 'loading', elapsedMs: live ? this.recordedMs : 0, capturing: this.capturing, input: live ? this.input : null, completion: this.completion }
  }

  /** Runs an exclusive operation, such as moving the data folder. Returns null if a session is active. */
  async alone<T>(f: () => Promise<T>): Promise<T | null> {
    if (this.hold || this.sessionId) return null
    this.hold = true
    try {
      await this.dropSpare()
      return await f()
    } finally {
      this.hold = false
      void this.next()
    }
  }

  private emit(e: EngineEvent): void {
    if (!this.completing) this.push.engine(e)
  }

  async start(s: Settings, title: string): Promise<string | null> {
    // A file is being prepared or the engine is being replaced, which takes seconds. The request must not be lost.
    for (const until = Date.now() + HOLD_MS; this.hold && !this.closed && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50))
    if (this.hold || this.closed) return null
    this.hold = true
    try {
      // Files yield to a live session and resume after it.
      if (this.completing) {
        const waiting = [this.sessionId!, ...this.queue]
        await this.defer()
        this.queue = waiting
        this.pushCompletion()
      }
      if (this.sessionId) return this.sessionId
      // The idle engine still holds the models of a file and their memory.
      await this.dropSpare()
      const setup = await this.prepare(s, false)
      // The application may have been closed during the preparation.
      if (this.closed) return null
      if (setup) return this.listen(s, title, setup)
      this.emit({ type: 'state', state: 'error', code: 'model-missing' })
      return null
    } finally {
      this.hold = false
      void this.next()
    }
  }

  private listen(s: Settings, title: string, setup: Omit<EngineSetup, 'wavPath' | 'batch'>): string {
    const store = this.store()
    const id = store.createSession(title, s.srcLang, s.tgtLang, s.recordAudio)
    this.begin(id, { ...setup, batch: false, wavPath: store.audioPath(id) }, false)
    this.expectKnown(id)
    this.audio = audioOf(s)
    if (this.plan?.recordOnly) {
      this.gaveUp = true
      this.emit({ type: 'state', state: this.state })
      this.awaitMemory(id, s)
    }
    this.launchRecorder()
    if (this.plan?.reason) this.emit({ type: 'notice', code: this.plan.reason })
    return id
  }

  /** Starts recognition as soon as memory is available. It then processes the recording from the beginning. */
  private awaitMemory(id: string, s: Settings): void {
    const waiting = (): boolean => this.sessionId === id && this.gaveUp && !this.engine && !this.finishing
    this.memoryWait = setTimeout(() => {
      if (!waiting()) return
      void this.prepare(s, false)
        .catch((e) => (log('session', e), null))
        .then((setup) => {
          if (!waiting()) return
          if (!setup || this.plan?.recordOnly) return this.awaitMemory(id, s)
          this.setup = { ...setup, terms: this.setup!.terms, batch: false, wavPath: this.setup!.wavPath }
          this.gaveUp = false
          if (!this.paused) this.emit({ type: 'state', state: 'loading' })
          this.launchEngine()
        })
    }, MEMORY_CHECK_MS)
  }

  /** Assigns numbers to enrolled voices, reusing existing ones if they already spoke in this session. */
  private expectKnown(id: string): void {
    const store = this.store()
    const used = store.speakers(id)
    let next = Math.max(0, ...used.map((x) => x.id), ...store.samples(id).map((x) => x.id)) + 1
    for (const p of store.people().filter((x) => x.enabled).slice(0, MAX_KNOWN_VOICES)) {
      this.known.set(used.find((x) => x.personId === p.id)?.id ?? next++, p.id)
    }
  }

  /** Transcribes media files in sequence. */
  import(paths: string[]): void {
    const s = getSettings()
    for (const path of paths) {
      const title = basename(path, extname(path)).slice(0, 200)
      this.queue.push(this.store().createSession(title, s.srcLang, s.tgtLang, s.recordAudio, path))
    }
    this.pushCompletion()
    void this.next()
  }

  /** Transcribes the unprocessed part of an interrupted session. */
  complete(id: string): void {
    if (id === this.sessionId || this.queue.includes(id) || !this.store().session(id)?.incomplete) return
    this.queue.push(id)
    this.pushCompletion()
    void this.next()
  }

  /**
   * Starts or resumes a second transcription of a finished recording. The first transcript is kept until the new one
   * is complete.
   */
  redo(id: string): void {
    const redo = this.store().createRedo(id)
    if (!redo || redo === this.sessionId || this.queue.includes(redo)) return
    this.queue.push(redo)
    this.pushCompletion()
    void this.next()
  }

  /** The application is about to quit; no new work is started. */
  close(): void {
    this.hold = this.closed = true
    this.queue = []
  }

  /** Removes a recording from the queue. */
  forget(id: string): void {
    this.queue = this.queue.filter((x) => x !== id)
    this.pushCompletion()
  }

  private progress = { posMs: 0, endMs: 0, reading: false }

  private get completion(): Completion | null {
    const id = this.completing ? this.sessionId! : ''
    // The progress of a second transcription is displayed at its original session.
    const shown = (x: string): string => (x && this.store().redoOf(x)) || x
    const redo = id !== '' && shown(id) !== id
    return id || this.queue.length ? { id: shown(id), redo, ...this.progress, queue: this.queue.map(shown) } : null
  }

  private pushCompletion(): void {
    this.push.completion(this.completion)
  }

  /** Starts the next waiting recording if the application is idle. */
  private async next(): Promise<void> {
    if (this.hold || this.closed || this.sessionId) return
    if (!this.queue.length) return void this.dropSpare()
    this.hold = true
    const id = this.queue.shift()!
    let started = false
    try {
      started = await this.work(id)
    } catch (e) {
      // A file that cannot be processed must not block the others.
      log('queue', e)
      this.push.engine({ type: 'notice', code: 'job-failed', detail: this.store().session(id)?.title })
    } finally {
      this.hold = false
      if (!started) {
        this.pushCompletion()
        void this.next()
      }
    }
  }

  private async work(id: string): Promise<boolean> {
    const store = this.store()
    const info = store.session(id)
    if (!info?.incomplete) return false
    const s = getSettings()
    const { models } = ensureDataDirs(s.dataDir)
    // Without the accurate model, the recording is processed by the live pipeline.
    const batch = ['refine', 'refine-n'].some((m) => isInstalled(models, model(m)))
    const key = JSON.stringify([s.tier, s.speakers, s.dataDir, info.srcLang, info.tgtLang, batch])
    // Memory held by an idle engine would appear to be missing, so its existing configuration is reused.
    if (this.spare?.key !== key) await this.dropSpare()
    const setup = this.spare
      ? { ...this.spare.setup, terms: store.activeTerms(info.srcLang), eco: powerMonitor.isOnBatteryPower() }
      : await this.prepare({ ...s, srcLang: info.srcLang, tgtLang: info.tgtLang }, batch)
    if (!setup) {
      this.queue = []
      this.push.engine({ type: 'notice', code: 'model-missing' })
      return false
    }
    // Preparation takes seconds, during which the user may have deleted the session.
    if (this.closed || !store.session(id)?.incomplete) return false
    const from = store.importPath(id)
    if (from && !existsSync(from)) {
      this.push.engine({ type: 'notice', code: 'import-missing', detail: info.title })
      return false
    }
    this.begin(id, { ...setup, batch, wavPath: store.audioPath(id) }, true)
    this.setupKey = batch ? key : null
    this.finishing = true
    if (from) {
      this.read(id, from).catch((e) => {
        log('import', e)
        if (this.sessionId === id) this.finish(false)
      })
    }
    else this.transcribe(id)
    return true
  }

  /** Extracts the audio of a media file, then transcribes the copy. */
  private async read(id: string, from: string): Promise<void> {
    const store = this.store()
    this.progress.reading = true
    this.pushCompletion()
    const d = (this.decoding = decodeMedia(from, this.setup!.wavPath, (posMs, endMs) => {
      if (this.decoding !== d) return
      this.progress = { posMs, endMs, reading: true }
      this.pushCompletion()
    }))
    const result = await d.result
    if (this.decoding !== d) return
    this.decoding = null
    if (result !== null && typeof result === 'object') {
      store.setImported(id, result.ms)
      if (result.damaged) this.push.engine({ type: 'notice', code: 'import-damaged', detail: store.session(id)?.title })
      this.progress = { posMs: 0, endMs: result.ms, reading: false }
      this.pushCompletion()
      return this.transcribe(id)
    }
    this.push.engine({ type: 'notice', code: result ?? 'import-failed', detail: store.session(id)?.title })
    this.finish(false)
    // The file is unsupported, so the session is discarded. After a write error it is kept, because the disk can be
    // cleared.
    if (result === 'import-failed') store.deleteSession(id)
  }

  private transcribe(id: string): void {
    this.recordedMs = this.store().session(id)?.durationMs ?? 0
    this.expectKnown(id)
    this.launchEngine()
  }

  private async prepare(s: Settings, batch: boolean): Promise<Omit<EngineSetup, 'wavPath' | 'batch'> | null> {
    const dirs = ensureDataDirs(s.dataDir)
    // A new engine is tested when the application starts.
    await this.engines.ready
    await this.cuda.ready
    await this.profile.ready
    const p = (this.plan = await plan(s, dirs.models, batch))
    const { tier } = p
    if (missingFor(dirs.models, tier).length) return null
    const { models, gpu, liveTranslation } = TIERS[tier]
    const found = gpu ? cardOf(await detectHardware()) : null
    const cuda = found && supports(found, 'cuda') ? this.cuda.active : null
    const card = deviceOn(found, cuda ? 'cuda' : 'vulkan')
    const installed = (id: string): boolean => isInstalled(dirs.models, model(id))
    const refiner = pickRefiner(tier, batch, installed, s.srcLang)
    const wording = batch ? pickWording(tier, installed, s.srcLang) : p.judge ? pickJudge(installed, s.srcLang) : undefined
    return {
      helperPath: bin('bin', 'lecturiend-helper.exe'),
      threads: this.profile.threads,
      llamaServerPath: this.serverPath,
      models: {
        vad: modelPath(dirs.models, models.vad),
        stream: modelPath(dirs.models, models.stream),
        refine: refiner && p.refine ? modelPath(dirs.models, refiner) : null,
        wording: wording ? modelPath(dirs.models, wording) : null,
        mt: modelPath(dirs.models, models.mt),
        diar: s.speakers && isInstalled(dirs.models, model(models.diar)) ? modelPath(dirs.models, models.diar) : null,
        voice: isInstalled(dirs.models, model(models.voice)) ? modelPath(dirs.models, models.voice) : null
      },
      devices: { stream: p.streamOnProcessor ? null : card, refine: card, mt: card },
      cuda,
      srcLang: s.srcLang,
      tgtLang: s.tgtLang,
      terms: this.store().activeTerms(s.srcLang),
      liveTranslation,
      translateLater: p.translateLater,
      eco: powerMonitor.isOnBatteryPower()
    }
  }

  private get serverPath(): string {
    return join(this.engines.runtime.llama, 'llama-server.exe')
  }

  private begin(id: string, setup: EngineSetup, completing: boolean): void {
    this.sessionId = id
    this.setup = setup
    this.completing = completing
    this.recordedMs = 0
    this.recorderFailed = null
    this.levelAt = Date.now()
    this.saved = { posMs: -1, endMs: -1, at: 0, open: false }
    this.failures = 0
    this.failedAt = -1
    this.gaveUp = this.paused = this.finishing = this.speech = this.unsaved = this.translatorFailed = false
    this.capturing = true
    this.input = { ...NO_INPUT }
    this.crashes = []
    this.recorderTries = 0
    this.aliases.clear()
    this.known.clear()
    this.blocker = powerSaveBlocker.start('prevent-app-suspension')
    this.progress = { posMs: 0, endMs: 0, reading: false }
    this.push.work('begin')
    if (completing) this.pushCompletion()
    else {
      this.push.session(id)
      this.emit({ type: 'state', state: 'loading' })
    }
  }

  // ---- recorder -----------------------------------------------------------

  private launchRecorder(): void {
    const proc = utilityProcess.fork(join(import.meta.dirname, 'recorder.js'), [], { serviceName: 'Lecturiend Recorder', stdio: ['ignore', 'ignore', 'pipe'] })
    this.recorder = proc
    const said = tailOf(proc)
    proc.on('message', (e: RecorderEvent) => {
      if (this.recorder !== proc) return
      this.watchRecorder()
      this.guard(() => this.onRecorder(e))
    })
    proc.on('exit', (code) => {
      if (this.recorder !== proc) return
      this.recorder = null
      clearTimeout(this.recorderWatch)
      if (code !== 0) log('recorder', `exit ${code} ${said()}`)
      if (this.finishing || !this.sessionId) return this.finishEngine()
      if (++this.recorderTries > RECORDER_TRIES) {
        // Report the failure instead of displaying a recording state that is no longer true.
        this.emit({ type: 'notice', code: 'recording-stopped' })
        this.finishing = true
        this.emit({ type: 'state', state: 'stopping' })
        return this.finishEngine()
      }
      // The file is intact up to the last few milliseconds; the new recorder appends to it.
      this.recorderFailed = this.paused ? null : { at: this.levelAt, heardMs: this.recordedMs }
      this.recordedMs = this.store().recordedMs(this.sessionId)
      this.setCapturing(this.paused)
      this.emit({ type: 'notice', code: 'recorder-restart', detail: `exit ${code}` })
      const id = this.sessionId
      setTimeout(() => this.sessionId === id && !this.recorder && !this.finishing && this.launchRecorder(), 200 * 2 ** (this.recorderTries - 1))
    })
    this.tell({ type: 'start', helperPath: this.setup!.helperPath, path: this.setup!.wavPath, audio: this.audio!, failed: this.recorderFailed })
    if (this.paused) this.tell({ type: 'pause' })
    this.watchRecorder()
  }

  private watchRecorder(): void {
    clearTimeout(this.recorderWatch)
    this.recorderWatch = setTimeout(() => {
      const proc = this.recorder
      if (!proc) return
      this.recorderWatch = setTimeout(() => {
        if (this.recorder !== proc) return
        log('recorder', 'not responding')
        proc.kill()
      }, GRACE_MS)
    }, this.finishing ? RECORDER_CLOSE_MS : RECORDER_SILENCE_MS)
  }

  private tell(c: RecorderCommand): void {
    this.recorder?.postMessage(c)
  }

  private setCapturing(on: boolean): void {
    if (this.capturing === on) return
    this.capturing = on
    this.emit({ type: 'capture', ok: on })
  }

  private setInput(change: Partial<InputStatus>): void {
    this.input = { ...this.input, ...change }
    this.emit({ type: 'input', input: this.input })
  }

  private onRecorder(e: RecorderEvent): void {
    if (e.type === 'ready') {
      if (!this.engine && !this.gaveUp) this.launchEngine()
    } else if (e.type === 'level') {
      // Only received audio proves that a new recorder works.
      if (e.elapsedMs > this.recordedMs) this.recorderTries = 0
      this.recordedMs = e.elapsedMs
      this.levelAt = Date.now()
      this.emit({ type: 'level', rms: e.rms, speech: this.speech, elapsedMs: e.elapsedMs })
    } else if (e.type === 'capture') this.setCapturing(e.ok)
    else if (e.type === 'gap') {
      this.setInput({ lostMs: this.input.lostMs + e.lostMs })
      if (this.sessionId) this.store().addGap(this.sessionId, e.atMs, e.lostMs)
      log('recorder', `${Math.round(e.lostMs)} ms of audio lost`)
    } else if (e.type === 'device') this.setInput({ device: e.device.name, fallback: e.device.fallback })
    else if (e.type === 'quality') this.setInput({ quality: e.quality })
    else if (e.type === 'notice') {
      log('recorder', `${e.code} ${e.detail ?? ''}`)
      this.emit(e)
    } else if (e.type === 'closed') {
      this.recordedMs = e.durationMs
      this.finishEngine()
    }
  }

  /**
   * Handles failures to save captions, for example because the disk is full.
   *
   * Later captions would hide the missing one, so the engine is stopped while recording continues. The transcript can be
   * completed from this position afterwards.
   */
  private guard(f: () => void): void {
    try {
      f()
    } catch (e) {
      log('session', e)
      if (this.unsaved || !this.sessionId) return
      this.unsaved = this.gaveUp = true
      clearTimeout(this.watchdog)
      const { engine } = this
      this.engine = null
      engine?.kill()
      this.push.engine({ type: 'notice', code: 'not-saved' })
      if (this.finishing && !this.recorder) this.finish(false)
      else this.emit({ type: 'state', state: this.state })
    }
  }

  // ---- engine -------------------------------------------------------------

  private launchEngine(): void {
    const id = this.sessionId
    if (!id) return
    const store = this.store()
    const { startMs, nextId, unfinished } = store.resumePoint(id)
    if (this.spare) this.engine = this.spare.proc
    else {
      const { speech, version } = this.engines.runtime
      const { cuda } = this.setup!
      // The library is loaded only if a model uses it, because the start of CUDA takes time and memory.
      const env = { ...process.env, ...(speech && { TRANSCRIBE_LIBRARY: speech }), ...(cuda && { GGML_BACKEND_PATH: cuda.speech }) }
      const proc = utilityProcess.fork(join(import.meta.dirname, 'engine.js'), [], { serviceName: 'Lecturiend Engine', env, stdio: ['ignore', 'ignore', 'pipe'] })
      log('engine', `started, version ${version}`)
      this.engine = proc
      const said = tailOf(proc)
      proc.on('message', (e: EngineEvent) => this.engine === proc && this.guard(() => this.onEngine(e)))
      proc.on('exit', (code) => {
        if (this.spare?.proc === proc) this.spare = null
        if (code !== 0 && this.engine === proc) log('engine', `exit ${code} ${said()}`)
        this.guard(() => this.onEngineExit(proc, code))
      })
    }
    this.spare = null
    const voices = new Map<number, { pcm: Int16Array; enrolled: boolean }>()
    for (const [n, person] of this.known) {
      const pcm = store.personSample(person)
      if (pcm) voices.set(n, { pcm, enrolled: true })
    }
    for (const v of store.samples(id)) voices.set(v.id, { pcm: v.pcm, enrolled: false })
    const config: EngineStart = {
      ...this.setup!,
      startOffsetMs: startMs,
      firstSegmentId: nextId,
      unfinished,
      voices: [...voices].map(([n, v]) => ({ id: n, ...v }))
    }
    this.push.card(Object.values(config.devices).some(Boolean))
    this.send({ type: 'start', config })
    if (this.finishing) this.send({ type: 'finish' })
    // The predecessor may have failed before it completed the last sentence before the pause.
    else if (this.paused) this.send({ type: 'settle' })
    this.watch(LOADING_MS)
  }

  /** Resolves when the memory of the engine has been released. */
  private async dropSpare(): Promise<void> {
    const proc = this.spare?.proc
    this.spare = null
    if (!proc) return
    const gone = new Promise<void>((r) => proc.once('exit', () => r()))
    proc.kill()
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))])
  }

  private send(c: EngineCommand): void {
    this.engine?.postMessage(c)
  }

  private finishEngine(): void {
    if (this.gaveUp || !this.setup) return this.finish(false)
    if (!this.engine) return this.launchEngine()
    this.send({ type: 'finish' })
    this.watch()
  }

  /** Terminates an unresponsive engine. Its successor resumes after the last caption. */
  private watch(ms = SILENCE_MS): void {
    clearTimeout(this.watchdog)
    const proc = this.engine
    if (!proc) return
    this.watchdog = setTimeout(() => {
      this.watchdog = setTimeout(() => {
        if (this.engine !== proc) return
        log('engine', 'not responding')
        proc.kill()
      }, GRACE_MS)
    }, ms)
  }

  private onEngine(e: EngineEvent): void {
    const id = this.sessionId
    if (!id) return
    this.watch(e.type === 'state' && e.state === 'loading' ? LOADING_MS : SILENCE_MS)
    if (e.type === 'segment') {
      const s = this.rename(e.segment)
      this.store().saveSegment(id, s)
      if (s.spk && this.store().ensureSpeaker(id, s.spk, this.known.get(s.spk) ?? null)) this.sendSpeakers()
      this.emit({ type: 'segment', segment: s })
    } else if (e.type === 'voice') {
      if (!this.aliases.has(e.id)) this.store().saveSample(id, e.id, e.pcm)
    } else if (e.type === 'same-voice') this.unite(id, e.from, e.into)
    else if (e.type === 'kept') {
      this.spare = { proc: this.engine!, key: this.setupKey, setup: this.setup! }
      this.engine = null
      clearTimeout(this.watchdog)
      this.finish(true)
    } else if (e.type === 'progress') {
      this.saveProgress(id, e.posMs, Math.max(this.recordedMs, e.endMs))
      if (this.completing) {
        this.progress = { posMs: e.doneMs, endMs: e.endMs, reading: false }
        this.pushCompletion()
      }
      this.emit(e)
    } else if (e.type === 'placement') this.push.placement(e.placement)
    else if (e.type === 'speech') this.speech = e.speech
    else if (e.type === 'state') {
      if (e.state === 'error') {
        log('engine', `${e.code}: ${e.detail}`)
        this.translatorFailed = e.code === 'translator-start'
        this.emit({ type: 'notice', code: e.code ?? 'engine-crash', detail: e.detail })
        if (e.code === 'model-load') void this.checkModels()
        this.engine?.kill()
      } else if (e.state === 'running') {
        this.translatorFailed = false
        this.emit({ type: 'state', state: this.state })
      }
    } else {
      if (e.type === 'notice') log('engine', `${e.code} ${e.detail ?? ''}`)
      if (e.type === 'notice' && e.code === 'slow-hardware' && this.plan) {
        saveSettings({ slowUntil: { ...getSettings().slowUntil, [this.plan.tier]: Date.now() + AVOID_SLOW_MS } })
        if (!TIERS[this.plan.tier].gpu) void this.profile.unsuitable()
      }
      this.emit(e)
    }
  }

  /**
   * Persists the position from which to resume after a crash. Captions are saved immediately, so an interval of a few
   * seconds is sufficient; an unchanged position is not written.
   */
  private saveProgress(id: string, posMs: number, endMs: number): void {
    if (this.saved.posMs === posMs && this.saved.endMs === endMs) return
    this.saved = { ...this.saved, posMs, endMs, open: true }
    if (Date.now() - this.saved.at >= PROGRESS_MS) this.flushProgress(id)
  }

  private flushProgress(id: string): void {
    if (!this.saved.open) return
    this.saved = { ...this.saved, open: false, at: Date.now() }
    this.store().setProgress(id, this.saved.posMs, this.saved.endMs)
  }

  private get state(): EngineState {
    return this.finishing ? 'stopping' : this.paused ? 'paused' : 'running'
  }

  private rename(s: Segment): Segment {
    let spk = s.spk
    while (spk && this.aliases.has(spk)) spk = this.aliases.get(spk)
    return spk === s.spk ? s : { ...s, spk }
  }

  private onEngineExit(proc: UtilityProcess, code: number): void {
    if (this.engine !== proc) return
    this.engine = null
    this.push.placement(null)
    const id = this.sessionId
    if (!id) return
    if (code === 0 && this.finishing) return this.finish(true)
    this.speech = false
    this.emit({ type: 'live', caption: null })
    this.flushProgress(id)
    const at = this.store().resumePoint(id).startMs
    this.failures = at > this.failedAt + 3000 ? 1 : this.failures + 1
    this.failedAt = at
    this.crashes = [...this.crashes.filter((t) => t > Date.now() - CRASHES_WITHIN_MS), Date.now()]
    if (this.failures > TRIES || this.crashes.length > CRASHES_MAX) {
      const { batch, models, devices } = this.setup!
      const mt = this.translatorFailed
      this.failures = 0
      this.crashes = []
      this.setupKey = null
      this.translatorFailed = false
      // An engine that has never completed a session is replaced before the plan is reduced.
      if (this.engines.demote()) this.setup = { ...withoutCuda(this.setup!), llamaServerPath: this.serverPath }
      else if (this.setup!.cuda) {
        this.cuda.disable()
        this.setup = withoutCuda(this.setup!)
        this.emit({ type: 'notice', code: 'cuda-fallback' })
      }
      else if (mt && devices.mt) this.setup = { ...this.setup!, devices: { ...devices, mt: null } }
      else if (mt && models.mt) {
        // Continue without translation rather than without captions.
        this.setup = { ...this.setup!, models: { ...models, mt: null } }
        this.emit({ type: 'notice', code: 'no-translation' })
      } else if (Object.values(devices).some(Boolean)) {
        // The graphics device or its driver is the most likely cause: continue on the processor.
        this.setup = { ...this.setup!, devices: { stream: null, refine: null, mt: null }, models: { ...models, refine: batch ? models.refine : null } }
        this.emit({ type: 'notice', code: 'cpu-fallback' })
      } else {
        this.gaveUp = true
        if (this.completing) this.push.engine({ type: 'notice', code: 'job-failed', detail: this.store().session(id)?.title })
        if (this.finishing) return this.finish(false)
        this.emit({ type: 'notice', code: 'recording-only' })
        this.emit({ type: 'state', state: this.state })
        return
      }
    } else this.emit({ type: 'notice', code: 'engine-crash', detail: `exit ${code}` })
    // Restart immediately after the first failure, then with exponential backoff.
    const wait = this.failures > 1 ? 1000 * 2 ** (this.failures - 2) : 0
    if (!wait) return this.launchEngine()
    setTimeout(() => this.sessionId === id && !this.engine && !this.gaveUp && this.launchEngine(), wait)
  }

  /**
   * Models that fail to load may be damaged on disk. Restarting is useless in that case, but downloading them again
   * helps.
   */
  private async checkModels(): Promise<void> {
    if (this.checking || !this.setup) return
    this.checking = true
    try {
      const damaged = await damagedModels(Object.values(this.setup.models).filter((p): p is string => !!p))
      if (damaged) this.push.engine({ type: 'notice', code: 'model-damaged' })
    } catch (e) {
      this.checking = false
      log('models', e)
    }
  }

  // ---- completion ---------------------------------------------------------

  private finish(complete: boolean): void {
    const id = this.sessionId
    clearTimeout(this.watchdog)
    clearTimeout(this.recorderWatch)
    clearTimeout(this.memoryWait)
    const { engine, recorder } = this
    this.engine = this.recorder = null
    this.decoding?.stop()
    this.decoding = null
    engine?.kill()
    recorder?.kill()
    // The next session must be able to start regardless of any failure here.
    if (id) {
      try {
        this.conclude(id, complete)
      } catch (e) {
        log('session', e)
        this.push.engine({ type: 'notice', code: 'not-saved' })
      }
    }
    if (powerSaveBlocker.isStarted(this.blocker)) powerSaveBlocker.stop(this.blocker)
    const completing = this.completing
    if (complete && !this.unsaved) {
      this.engines.prove()
      if (this.setup?.cuda) this.cuda.prove()
    }
    this.push.work('end')
    this.push.placement(null)
    this.sessionId = this.setup = null
    this.completing = false
    if (completing) this.pushCompletion()
    else {
      this.push.session(null)
      this.push.engine({ type: 'state', state: 'idle' })
    }
    this.ended.splice(0).forEach((f) => f())
    void this.next()
  }

  private conclude(id: string, complete: boolean): void {
    const store = this.store()
    this.flushProgress(id)
    // The duration on disk is authoritative, not the one reported by the recorder.
    store.setDuration(id, Math.max(this.recordedMs, this.completing ? 0 : store.recordedMs(id)))
    const s = store.session(id)
    // Discard empty sessions that were cancelled immediately.
    if (s && !this.completing && s.segmentCount === 0 && s.durationMs < 5000) store.deleteSession(id)
    else if (!complete || this.unsaved) return
    else if (store.redoOf(id)) this.replace(id)
    else store.setComplete(id)
  }

  private replace(redoId: string): void {
    const store = this.store()
    const id = store.redoOf(redoId)!
    const m = store.applyRedo(redoId)
    this.push.engine({ type: 'notice', code: m ? 'redo-done' : 'redo-empty', detail: store.session(id)?.title })
  }

  pause(): void {
    if (this.completing || this.finishing || !this.sessionId) return
    this.paused = true
    this.tell({ type: 'pause' })
    this.send({ type: 'settle' })
    this.push.work('pause')
    this.emit({ type: 'state', state: this.state })
  }

  resume(): void {
    if (!this.paused || this.finishing) return
    this.paused = false
    this.tell({ type: 'resume' })
    this.push.work('resume')
    this.emit({ type: 'state', state: this.engine || this.gaveUp ? this.state : 'loading' })
  }

  updateAudio(s: Settings): void {
    if (!this.audio) return
    this.audio = audioOf(s)
    this.tell({ type: 'set-audio', audio: this.audio })
  }

  updateTerms(): void {
    if (!this.setup) return
    this.setup.terms = this.store().activeTerms(this.setup.srcLang)
    this.send({ type: 'set-terms', terms: this.setup.terms })
  }

  /** Merges two speaker numbers identified as the same person. User input takes precedence. */
  private unite(id: string, from: number, into: number): void {
    const store = this.store()
    store.ensureSpeaker(id, into, this.known.get(into) ?? null)
    const [a, b] = [from, into].map((n) => store.speakers(id).find((s) => s.id === n))
    if (a && b && a.name && b.name && a.name !== b.name) return
    if (a && b && a.name && !b.name) store.saveSpeaker(id, { id: into, name: a.name, role: a.role })
    store.mergeSpeakers(id, from, into)
    this.merge(from, into)
    this.sendSpeakers()
  }

  merge(from: number, into: number): void {
    this.aliases.set(from, into)
  }

  sendSpeakers(): void {
    if (this.sessionId) this.push.speakers(this.sessionId, this.store().speakers(this.sessionId))
  }

  /** Stops recording and completes the transcript. Resolves when both are finished. */
  stop(): Promise<void> {
    if (!this.sessionId) return Promise.resolve()
    const done = new Promise<void>((r) => this.ended.push(r))
    if (!this.finishing) {
      this.finishing = true
      this.emit({ type: 'state', state: 'stopping' })
      if (this.recorder) {
        this.tell({ type: 'stop' })
        this.watchRecorder()
      } else this.finishEngine()
    }
    return done
  }

  /** Defers the remaining transcription, including all queued files. The recording is safely stored on disk. */
  async defer(): Promise<void> {
    if (this.completing || !this.sessionId) this.queue = []
    if (!this.sessionId) this.pushCompletion()
    if (!this.sessionId) return
    if (this.recorder) {
      const closed = new Promise<void>((r) => this.recorder!.once('exit', () => r()))
      this.finishing = true
      this.tell({ type: 'stop' })
      await Promise.race([closed, new Promise((r) => setTimeout(r, 3000))])
    }
    this.finish(false)
  }
}

