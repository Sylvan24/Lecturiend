import { app, powerSaveBlocker, utilityProcess, type UtilityProcess } from 'electron'
import { join } from 'node:path'
import { TIERS } from '../shared/catalog'
import type { EngineCommand, EngineEvent, EngineStart, Settings, TierId } from '../shared/types'
import { detectHardware } from './hardware'
import { missingFor, modelPath } from './models'
import { bin } from './paths'
import { ensureDataDirs } from './settings'
import type { Store } from './store'

const MAX_RESTARTS = 3

export async function resolveTier(s: Settings): Promise<TierId> {
  return s.tier === 'auto' ? (await detectHardware()).recommended : s.tier
}

/** Development builds can read a WAV file at speaking pace instead of a device, for UI tests. */
const testAudio = app.isPackaged ? undefined : process.env.LECTURIEND_TEST_AUDIO

const audioOf = (s: Settings): EngineStart['audio'] =>
  testAudio
    ? { kind: 'file', path: testAudio, speed: 1 }
    : { kind: s.audioKind, deviceId: s.audioKind === 'mic' ? s.micId : s.loopbackId }

/** Owns the engine process for one recording at a time and restarts it after a crash. */
export class SessionRunner {
  sessionId: string | null = null
  private proc: UtilityProcess | null = null
  private config: EngineStart | null = null
  private elapsedMs = 0
  private lastId = 0
  private restarts = 0
  private paused = false
  private ending: (() => void) | null = null
  private blocker = -1

  constructor(
    private readonly store: () => Store,
    private readonly emit: (e: EngineEvent) => void,
    private readonly onSession: (id: string | null) => void
  ) {}

  async start(s: Settings, title: string): Promise<string | null> {
    if (this.sessionId) return this.sessionId
    const dirs = ensureDataDirs(s.dataDir)
    const tier = await resolveTier(s)
    if (missingFor(dirs.models, tier).length) {
      this.emit({ type: 'state', state: 'error', code: 'model-missing' })
      return null
    }
    const { models, gpu, liveTranslation } = TIERS[tier]
    const hw = await detectHardware()
    const id = this.store().createSession(title, s.srcLang, s.tgtLang)
    this.sessionId = id
    this.elapsedMs = 0
    this.lastId = 0
    this.restarts = 0
    this.paused = false
    this.config = {
      helperPath: bin('bin', 'lecturiend-helper.exe'),
      llamaServerPath: bin('llama', 'llama-server.exe'),
      models: {
        vad: modelPath(dirs.models, models.vad),
        stream: modelPath(dirs.models, models.stream),
        refine: models.refine && modelPath(dirs.models, models.refine),
        mt: modelPath(dirs.models, models.mt)
      },
      gpuUuid: gpu ? (hw.gpus.find((g) => !g.integrated)?.uuid ?? null) : null,
      audio: audioOf(s),
      srcLang: s.srcLang,
      tgtLang: s.tgtLang,
      terms: this.store().activeTerms(),
      liveTranslation,
      wavPath: s.recordAudio ? this.store().audioPath(id) : null,
      startOffsetMs: 0,
      firstSegmentId: 1
    }
    this.blocker = powerSaveBlocker.start('prevent-app-suspension')
    this.onSession(id)
    this.launch()
    return id
  }

  private launch(): void {
    const proc = utilityProcess.fork(join(import.meta.dirname, 'engine.js'), [], { serviceName: 'Lecturiend Engine' })
    this.proc = proc
    proc.on('message', (e: EngineEvent) => this.onEvent(e))
    proc.on('exit', (code) => this.onExit(proc, code))
    this.send({
      type: 'start',
      config: { ...this.config!, startOffsetMs: this.elapsedMs, firstSegmentId: this.lastId + 1 }
    })
  }

  private send(c: EngineCommand): void {
    this.proc?.postMessage(c)
  }

  private onEvent(e: EngineEvent): void {
    const id = this.sessionId
    if (id && e.type === 'segment') {
      this.lastId = Math.max(this.lastId, e.segment.id)
      this.store().saveSegment(id, e.segment)
      this.store().setDuration(id, e.segment.t1)
    } else if (e.type === 'level') this.elapsedMs = e.elapsedMs
    else if (e.type === 'state') {
      if (e.state === 'idle') return // announced once the process is really gone
      if (e.state === 'running' && this.paused) this.paused = false
      if (e.state === 'error') {
        this.emit(e)
        this.finish(false)
        return
      }
    }
    this.emit(e)
  }

  private onExit(proc: UtilityProcess, code: number): void {
    if (this.proc !== proc) return
    this.proc = null
    if (this.ending || !this.sessionId) return this.finish(true)
    if (++this.restarts > MAX_RESTARTS) {
      this.emit({ type: 'state', state: 'error', code: 'engine-crash', detail: `exit ${code}` })
      return this.finish(false)
    }
    this.emit({ type: 'notice', code: 'engine-crash', detail: `exit ${code}` })
    this.launch()
  }

  private finish(announce: boolean): void {
    const id = this.sessionId
    if (id) {
      this.store().setDuration(id, this.elapsedMs)
      const s = this.store().session(id)
      // Do not keep empty sessions from a start that failed or was cancelled at once.
      if (s && s.segmentCount === 0 && this.elapsedMs < 5000) this.store().deleteSession(id)
    }
    const p = this.proc
    this.proc = null
    p?.kill()
    if (powerSaveBlocker.isStarted(this.blocker)) powerSaveBlocker.stop(this.blocker)
    this.sessionId = null
    this.onSession(null)
    if (announce) this.emit({ type: 'state', state: 'idle' })
    this.ending?.()
    this.ending = null
  }

  pause(): void {
    this.paused = true
    this.send({ type: 'pause' })
  }

  resume(): void {
    this.send({ type: 'resume' })
  }

  updateAudio(s: Settings): void {
    if (!this.config) return
    const audio = audioOf(s)
    this.config.audio = audio
    this.send({ type: 'set-audio', audio })
  }

  updateTerms(): void {
    if (!this.config || !this.sessionId) return
    this.config.terms = this.store().activeTerms()
    this.send({ type: 'set-terms', terms: this.config.terms })
  }

  stop(): Promise<void> {
    if (!this.sessionId) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.finish(true), 40_000)
      this.ending = () => {
        clearTimeout(timer)
        resolve()
      }
      this.send({ type: 'stop' })
    })
  }
}
