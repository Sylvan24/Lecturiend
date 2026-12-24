import { app, powerMonitor, powerSaveBlocker, utilityProcess, type UtilityProcess } from 'electron'
import os from 'node:os'
import { join } from 'node:path'
import { model, TIERS } from '../shared/catalog'
import { planSession, type Plan } from '../shared/plan'
import type { AudioConfig, EngineCommand, EngineEvent, EngineStart, EngineState, Segment, Settings, Speaker, TierId } from '../shared/types'
import type { RecorderEvent } from '../engine/recorder'
import type { RecorderCommand } from '../recorder'
import { detectHardware, freeVramMiB } from './hardware'
import { isInstalled, missingFor, modelPath } from './models'
import { bin } from './paths'
import { ensureDataDirs, getSettings, saveSettings } from './settings'
import type { Store } from './store'

/** Engine failures in a row without any progress before a change of plan. */
const TRIES = 2
/** A finishing engine that says nothing for this long is stuck. */
const SILENCE_MS = 90_000
/** Enrolled voices given to a session; every one costs a little computing time. */
const MAX_KNOWN_VOICES = 6
/** How long "automatic" avoids a tier that could not keep up. The cause may have been another program. */
const AVOID_SLOW_MS = 7 * 86_400_000

export async function resolveTier(s: Settings): Promise<TierId> {
  return s.tier === 'auto' ? (await detectHardware()).recommended : s.tier
}

async function plan(s: Settings, models: string): Promise<Plan> {
  const gpu = (await detectHardware()).gpus.find((g) => !g.integrated)
  const tiers = Object.keys(TIERS) as TierId[]
  return planSession({
    chosen: s.tier === 'auto' ? null : s.tier,
    vramTotalMiB: gpu ? gpu.memoryTotal / 1048576 : 0,
    vramFreeMiB: gpu ? await freeVramMiB() : 0,
    ramFreeMiB: os.freemem() / 1048576,
    installed: tiers.filter((t) => !missingFor(models, t).length),
    slow: tiers.filter((t) => (s.slowUntil[t] ?? 0) > Date.now())
  })
}

/** Development builds can read a WAV file at speaking pace instead of a device, for UI tests. */
const testAudio = app.isPackaged ? undefined : process.env.LECTURIEND_TEST_AUDIO

const audioOf = (s: Settings): AudioConfig =>
  testAudio
    ? { kind: 'file', path: testAudio, speed: 1 }
    : { kind: s.audioKind, deviceId: s.audioKind === 'mic' ? s.micId : s.loopbackId }

type EngineSetup = Omit<EngineStart, 'startOffsetMs' | 'firstSegmentId' | 'unfinished' | 'voices'>

export interface Completion {
  id: string
  posMs: number
  endMs: number
}

/**
 * Runs one session at a time with two processes that share nothing but a file:
 * the recorder writes the sound, the engine follows and transcribes it. When the
 * engine dies, a new one continues where the saved captions end.
 */
export class SessionRunner {
  sessionId: string | null = null
  /** The session is an earlier one whose transcript is being completed. */
  completing = false
  private recorder: UtilityProcess | null = null
  private engine: UtilityProcess | null = null
  private setup: EngineSetup | null = null
  private plan: Plan | null = null
  private audio: AudioConfig | null = null
  private recordedMs = 0
  private failedAt = -1
  private failures = 0
  private gaveUp = false
  private paused = false
  /** Recording has ended; the engine is working through the rest. */
  private finishing = false
  private speech = false
  private aliases = new Map<number, number>()
  private known = new Map<number, string>()
  private ended: (() => void)[] = []
  private watchdog: NodeJS.Timeout | undefined
  private blocker = -1

  constructor(
    private readonly store: () => Store,
    private readonly push: {
      engine(e: EngineEvent): void
      session(id: string | null): void
      speakers(id: string, s: Speaker[]): void
      completion(c: Completion | null): void
    }
  ) {
    for (const [event, eco] of [['on-battery', true], ['on-ac', false]] as const) {
      powerMonitor.on(event as 'on-battery', () => {
        if (!this.setup) return
        this.setup.eco = eco
        this.send({ type: 'set-eco', eco })
      })
    }
  }

  private emit(e: EngineEvent): void {
    if (!this.completing) this.push.engine(e)
  }

  async start(s: Settings, title: string): Promise<string | null> {
    if (this.completing) await this.defer()
    if (this.sessionId) return this.sessionId
    const setup = await this.prepare(s)
    if (!setup) {
      this.emit({ type: 'state', state: 'error', code: 'model-missing' })
      return null
    }
    const store = this.store()
    const id = store.createSession(title, s.srcLang, s.tgtLang, s.recordAudio)
    this.begin(id, { ...setup, batch: false, wavPath: store.audioPath(id) }, false)
    store.people().filter((p) => p.enabled).slice(0, MAX_KNOWN_VOICES).forEach((p, i) => this.known.set(i + 1, p.id))
    this.audio = audioOf(s)
    this.launchRecorder()
    if (this.plan?.reason) this.emit({ type: 'notice', code: this.plan.reason })
    return id
  }

  /** Transcribe what an interrupted session recorded but never processed. */
  async complete(id: string): Promise<boolean> {
    if (this.sessionId) return false
    const store = this.store()
    const info = store.session(id)
    if (!info?.incomplete) return false
    const s = getSettings()
    const setup = await this.prepare({ ...s, srcLang: info.srcLang, tgtLang: info.tgtLang })
    if (!setup) return false
    this.begin(id, { ...setup, batch: setup.models.refine === modelPath(ensureDataDirs(s.dataDir).models, 'refine'), wavPath: store.audioPath(id) }, true)
    this.finishing = true
    this.launchEngine()
    return true
  }

  private async prepare(s: Settings): Promise<Omit<EngineSetup, 'wavPath' | 'batch'> | null> {
    const dirs = ensureDataDirs(s.dataDir)
    const p = (this.plan = await plan(s, dirs.models))
    const { tier } = p
    if (missingFor(dirs.models, tier).length) return null
    const { models, gpu, liveTranslation } = TIERS[tier]
    const hw = await detectHardware()
    // A refiner from an earlier version is better than none until the new one is downloaded.
    const refiner = ['refine', 'refine-l', 'refine-s'].find((id) => isInstalled(dirs.models, model(id)))
    return {
      helperPath: bin('bin', 'lecturiend-helper.exe'),
      llamaServerPath: bin('llama', 'llama-server.exe'),
      models: {
        vad: modelPath(dirs.models, models.vad),
        stream: modelPath(dirs.models, models.stream),
        refine: refiner && p.refine ? modelPath(dirs.models, refiner) : null,
        mt: modelPath(dirs.models, models.mt),
        diar: s.speakers && isInstalled(dirs.models, model(models.diar)) ? modelPath(dirs.models, models.diar) : null,
        voice: isInstalled(dirs.models, model(models.voice)) ? modelPath(dirs.models, models.voice) : null
      },
      gpuUuid: gpu ? (hw.gpus.find((g) => !g.integrated)?.uuid ?? null) : null,
      translateOnCpu: false,
      srcLang: s.srcLang,
      tgtLang: s.tgtLang,
      terms: this.store().activeTerms(),
      liveTranslation,
      translateLater: p.translateLater,
      eco: powerMonitor.isOnBatteryPower()
    }
  }

  private begin(id: string, setup: EngineSetup, completing: boolean): void {
    this.sessionId = id
    this.setup = setup
    this.completing = completing
    this.recordedMs = 0
    this.failures = 0
    this.failedAt = -1
    this.gaveUp = this.paused = this.finishing = this.speech = false
    this.aliases.clear()
    this.known.clear()
    this.blocker = powerSaveBlocker.start('prevent-app-suspension')
    if (completing) this.push.completion({ id, posMs: 0, endMs: 0 })
    else {
      this.push.session(id)
      this.emit({ type: 'state', state: 'loading' })
    }
  }

  // ---- recorder -----------------------------------------------------------

  private launchRecorder(): void {
    const proc = utilityProcess.fork(join(import.meta.dirname, 'recorder.js'), [], { serviceName: 'Lecturiend Recorder' })
    this.recorder = proc
    proc.on('message', (e: RecorderEvent) => this.onRecorder(e))
    proc.on('exit', (code) => {
      if (this.recorder !== proc) return
      this.recorder = null
      if (this.finishing || !this.sessionId) return this.finishEngine()
      // The file is intact up to the last few milliseconds; carry on writing to it.
      this.emit({ type: 'notice', code: 'recorder-restart', detail: `exit ${code}` })
      setTimeout(() => this.sessionId && !this.recorder && !this.finishing && this.launchRecorder(), 200)
    })
    this.tell({ type: 'start', helperPath: this.setup!.helperPath, path: this.setup!.wavPath, audio: this.audio! })
    if (this.paused) this.tell({ type: 'pause' })
  }

  private tell(c: RecorderCommand): void {
    this.recorder?.postMessage(c)
  }

  private onRecorder(e: RecorderEvent): void {
    if (e.type === 'ready') {
      if (!this.engine && !this.gaveUp) this.launchEngine()
    } else if (e.type === 'level') {
      this.recordedMs = e.elapsedMs
      this.emit({ type: 'level', rms: e.rms, speech: this.speech, elapsedMs: e.elapsedMs })
    } else if (e.type === 'notice') this.emit(e)
    else if (e.type === 'closed') {
      this.recordedMs = e.durationMs
      this.finishEngine()
    }
  }

  // ---- engine -------------------------------------------------------------

  private launchEngine(): void {
    const id = this.sessionId
    if (!id) return
    const store = this.store()
    const { startMs, nextId, unfinished } = store.resumePoint(id)
    const proc = utilityProcess.fork(join(import.meta.dirname, 'engine.js'), [], { serviceName: 'Lecturiend Engine' })
    this.engine = proc
    proc.on('message', (e: EngineEvent) => this.engine === proc && this.onEngine(e))
    proc.on('exit', (code) => this.onEngineExit(proc, code))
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
    this.send({ type: 'start', config })
    if (this.finishing) this.send({ type: 'finish' })
    this.watch()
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

  private watch(): void {
    clearTimeout(this.watchdog)
    if (this.finishing) this.watchdog = setTimeout(() => this.engine?.kill(), SILENCE_MS)
  }

  private onEngine(e: EngineEvent): void {
    const id = this.sessionId
    if (!id) return
    this.watch()
    if (e.type === 'segment') {
      const s = this.rename(e.segment)
      this.store().saveSegment(id, s)
      if (s.spk && this.store().ensureSpeaker(id, s.spk, this.known.get(s.spk) ?? null)) this.sendSpeakers()
      this.emit({ type: 'segment', segment: s })
    } else if (e.type === 'voice') {
      if (!this.aliases.has(e.id)) this.store().saveSample(id, e.id, e.pcm)
    } else if (e.type === 'same-voice') this.unite(id, e.from, e.into)
    else if (e.type === 'progress') {
      this.store().setProgress(id, e.posMs, Math.max(this.recordedMs, e.endMs))
      if (this.completing) this.push.completion({ id, posMs: e.doneMs, endMs: e.endMs })
      this.emit(e)
    } else if (e.type === 'speech') this.speech = e.speech
    else if (e.type === 'state') {
      if (e.state === 'error') {
        this.emit({ type: 'notice', code: e.code ?? 'engine-crash', detail: e.detail })
        this.engine?.kill()
      } else if (e.state === 'running') this.emit({ type: 'state', state: this.state })
    } else {
      if (e.type === 'notice' && e.code === 'slow-hardware' && this.plan) {
        saveSettings({ slowUntil: { ...getSettings().slowUntil, [this.plan.tier]: Date.now() + AVOID_SLOW_MS } })
      }
      this.emit(e)
    }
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
    const id = this.sessionId
    if (!id) return
    if (code === 0 && this.finishing) return this.finish(true)
    this.speech = false
    this.emit({ type: 'live', caption: null })
    const at = this.store().resumePoint(id).startMs
    this.failures = at > this.failedAt + 3000 ? 1 : this.failures + 1
    this.failedAt = at
    if (this.failures > TRIES) {
      if (this.setup!.gpuUuid) {
        // The graphics card or its driver is the likeliest cause: go on without it.
        this.setup = { ...this.setup!, gpuUuid: null, models: { ...this.setup!.models, refine: null } }
        this.failures = 0
        this.emit({ type: 'notice', code: 'cpu-fallback' })
      } else {
        this.gaveUp = true
        if (this.finishing) return this.finish(false)
        this.emit({ type: 'notice', code: 'recording-only' })
        this.emit({ type: 'state', state: this.state })
        return
      }
    } else this.emit({ type: 'notice', code: 'engine-crash', detail: `exit ${code}` })
    this.launchEngine()
  }

  // ---- end ----------------------------------------------------------------

  private finish(complete: boolean): void {
    const id = this.sessionId
    clearTimeout(this.watchdog)
    const { engine, recorder } = this
    this.engine = this.recorder = null
    engine?.kill()
    recorder?.kill()
    if (id) {
      const store = this.store()
      store.setDuration(id, this.recordedMs)
      const s = store.session(id)
      // Do not keep empty sessions that were cancelled at once.
      if (s && s.segmentCount === 0 && s.durationMs < 5000) store.deleteSession(id)
      else if (complete) store.setComplete(id)
    }
    if (powerSaveBlocker.isStarted(this.blocker)) powerSaveBlocker.stop(this.blocker)
    const completing = this.completing
    this.sessionId = this.setup = null
    this.completing = false
    if (completing) this.push.completion(null)
    else {
      this.push.session(null)
      this.push.engine({ type: 'state', state: 'idle' })
    }
    this.ended.splice(0).forEach((f) => f())
  }

  pause(): void {
    if (this.completing || this.finishing || !this.sessionId) return
    this.paused = true
    this.tell({ type: 'pause' })
    this.send({ type: 'settle' })
    this.emit({ type: 'state', state: this.state })
  }

  resume(): void {
    if (!this.paused) return
    this.paused = false
    this.tell({ type: 'resume' })
    this.emit({ type: 'state', state: this.engine ? this.state : 'loading' })
  }

  updateAudio(s: Settings): void {
    if (!this.audio) return
    this.audio = audioOf(s)
    this.tell({ type: 'set-audio', audio: this.audio })
  }

  updateTerms(): void {
    if (!this.setup) return
    this.setup.terms = this.store().activeTerms()
    this.send({ type: 'set-terms', terms: this.setup.terms })
  }

  /** The engine noticed that two numbers are one person. What the user entered wins. */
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

  /** Stop recording and finish the transcript. Resolves when both are done. */
  stop(): Promise<void> {
    if (!this.sessionId) return Promise.resolve()
    const done = new Promise<void>((r) => this.ended.push(r))
    if (!this.finishing) {
      this.finishing = true
      this.emit({ type: 'state', state: 'stopping' })
      if (this.recorder) this.tell({ type: 'stop' })
      else this.finishEngine()
      this.watch()
    }
    return done
  }

  /** Leave the rest of the transcript for later. The recording is safe on disk. */
  async defer(): Promise<void> {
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

