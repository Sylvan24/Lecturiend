import { app, dialog, ipcMain, Menu, powerMonitor, protocol, session, shell } from 'electron'
import { execFile } from 'node:child_process'
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import type { Acceleration, Placement } from '../shared/acceleration'
import type { Api } from '../shared/api'
import { translatorDevice } from '../shared/cards'
import type { CudaLibraries } from '../shared/cuda'
import { model, TIERS } from '../shared/catalog'
import { TERM_PACKS } from '../shared/packs'
import { graphicsProfile } from '../shared/runtime'
import type { AudioDevice, GlossaryTerm, Speaker } from '../shared/types'
import { Translator } from '../engine/translator'
import { inspect } from './acceleration'
import { MEDIA_EXTENSIONS } from './decode'
import { ask } from './dialogs'
import { createCuda, createEngines, createProfiles, createUpdater, helper, needsProfile, speechFolder } from './engine-setup'
import { render } from './exporters'
import { cardOf, detectHardware, forgetHardware, useLibraries } from './hardware'
import { log, logDir } from './log'
import { extractChineseTerms, extractTerms, MaterialError, parseGlossary, readMaterial } from './materials'
import { Downloader, isInstalled, missingFor, modelPath, modelStatus, removeModel } from './models'
import { moveData } from './move'
import { copyFor, folderState, renew, troubleOf } from './open'
import { fetchPack } from './packs'
import { bin } from './paths'
import { PowerMonitor } from './power'
import { resolveTier, SessionRunner } from './session'
import { ensureDataDirs, getSettings, saveDataDir, saveSettings, suggestDataDir } from './settings'
import { Store } from './store'
import { applyOverlay, applyTheme, closeForGood, createMain, look, mainWindow, overlayVisible, push, toggleOverlay, trusted } from './windows'

const run = promisify(execFile)

if (needsProfile) process.exit(1)
if (process.env.LECTURIEND_USER_DATA) app.setPath('userData', resolve(process.env.LECTURIEND_USER_DATA))
// The running instance owns the data. This one must exit before accessing any of it.
const first = app.requestSingleInstanceLock()
if (!first) app.exit(0)

// A lecture may be in progress: log the error and continue instead of showing the default Electron dialog.
process.on('uncaughtException', (e) => {
  log('main', e)
  push('engine', { type: 'notice', code: 'action-failed' })
})
process.on('unhandledRejection', (e) => log('main', e))
protocol.registerSchemesAsPrivileged([{ scheme: 'recording', privileges: { stream: true, supportFetchAPI: true } }])

let store: Store
const openStore = (): void => {
  const d = ensureDataDirs()
  store = new Store(d.db, d.audio)
}

/**
 * Opens the data folder and asks the user how to proceed on failure. Data is never deleted or replaced without
 * confirmation. Returns false if the application should quit.
 */
async function openData(): Promise<boolean> {
  for (;;) {
    const s = getSettings()
    try {
      const state = folderState(s.dataDir)
      if (state === 'offline') {
        if (s.onboarded) throw new Error('data drive missing')
        // Nothing has been stored yet, so another drive can be used.
        saveSettings({ dataDir: suggestDataDir() })
      } else if (state === 'absent' && s.onboarded) {
        log('data', 'data folder missing, setup restarted')
        saveSettings({ onboarded: false })
      }
      ensureDataDirs()
    } catch (e) {
      log('data', e)
      const answer = await ask('folder', ['retry', 'other', 'quit'], s.dataDir)
      if (answer === 'quit') return false
      if (answer === 'other') {
        const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
        if (r.filePaths[0]) saveDataDir(ownFolder(r.filePaths[0]))
      }
      continue
    }
    try {
      const d = ensureDataDirs()
      if (!existsSync(d.db) && (copyFor(d.db) || readdirSync(d.audio).some((f) => f.endsWith('.wav')))) throw Object.assign(new Error('database missing'), { errcode: 26 })
      openStore()
      // Persist the folder now. Until the first save, it would be selected anew on every start.
      saveSettings({})
      return true
    } catch (e) {
      log('data', e)
      const { db, audio } = ensureDataDirs()
      const trouble = troubleOf(e)
      if (trouble === 'newer') {
        await ask('newer', ['quit'])
        return false
      }
      if (trouble === 'unavailable') {
        if ((await ask('unavailable', ['retry', 'quit'], String((e as Error).message))) === 'quit') return false
        continue
      }
      const copy = copyFor(db)
      const answer = copy
        ? await ask(['damaged', 'withCopy'], ['restore', 'fresh', 'quit'], new Date(copy.at).toLocaleString(s.uiLang === 'zh' ? 'zh-CN' : 'en'))
        : await ask(['damaged', 'noCopy'], ['fresh', 'quit'])
      if (answer === 'quit') return false
      try {
        const title = (d: Date): string => `${s.uiLang === 'zh' ? '找回的录音' : 'Recovered recording'} ${d.toLocaleString(s.uiLang === 'zh' ? 'zh-CN' : 'en')}`
        const done = renew(db, audio, answer === 'restore', title, s.srcLang, s.tgtLang)
        store = done.store
        log('data', `database recreated, ${done.found} recordings restored`)
        if (existsSync(done.aside)) await ask('renewed', ['ok'], done.aside)
        return true
      } catch (again) {
        log('data', again)
        await ask('failed', ['ok'], String((again as Error).message))
      }
    }
  }
}

/** Uses a dedicated subfolder unless the user selected an existing Lecturiend folder. */
const ownFolder = (picked: string): string =>
  existsSync(join(picked, 'models')) || existsSync(join(picked, 'lecturiend.db')) || /lecturiend/i.test(basename(picked)) ? picked : join(picked, 'LecturiendData')

const DAY_MS = 86_400_000
/** Creates one backup per day while the application is idle. */
async function keepCopy(): Promise<void> {
  if (runner.sessionId || !store.backupOlderThan(DAY_MS)) return
  try {
    await store.backup()
  } catch (e) {
    log('backup', e)
    push('engine', { type: 'notice', code: 'backup-failed' })
  }
}

const downloader = new Downloader()
const power = new PowerMonitor({
  helper: bin('bin', 'lecturiend-helper.exe'),
  card: async () => cardOf(await detectHardware())?.id ?? null,
  push: (r) => push('power', r)
})
const engines = createEngines(
  (s) => push('engines', s),
  () => {
    log('engine', 'replaced by the preceding version')
    void cuda.boot()
    // The window may not have loaded yet.
    setTimeout(() => push('engine', { type: 'notice', code: 'engine-rollback' }), mainWindow()?.webContents.isLoading() === false ? 0 : 3000)
  }
)
let cudaInUse: CudaLibraries | null = null
const cuda = createCuda(() => engines.runtime, (s) => {
  if (cuda.active !== cudaInUse) forgetHardware()
  cudaInUse = cuda.active
  push('cuda', s)
  void detectHardware().then((h) => profiles.setGraphics(graphicsProfile(h, cuda.driver, cudaInUse !== null))).catch((e) => log('profile', e))
})
useLibraries(
  async () => {
    await cuda.ready
    return { speech: engines.runtime.speech ?? process.env.TRANSCRIBE_LIBRARY, cuda: cuda.active?.speech ?? null }
  },
  () => cuda.disable()
)
const updater = createUpdater((u) => push('update', u))
const profiles = createProfiles(
  () => engines.runtime.version,
  () => !runner.sessionId && !downloader.active && !termTranslator && !powerMonitor.isOnBatteryPower()
)
/** Hardware acceleration of the loaded models, determined from their processes. */
let acceleration: Acceleration | null = null
let placed: Placement | null = null
async function showPlacement(p: Placement | null): Promise<void> {
  placed = p
  let next: Acceleration | null = null
  if (p) next = await inspect(p, engines.runtime, speechFolder, helper).catch((e) => (log('acceleration', e), null))
  // The engine may have been replaced in the meantime.
  if (placed !== p) return
  acceleration = next
  push('acceleration', next)
}
const runner = new SessionRunner(() => store, engines, cuda, profiles, {
  engine: (e) => push('engine', e),
  session: (id) => push('session', id),
  speakers: (id, speakers) => push('speakers', { id, speakers }),
  completion: (c) => push('completion', c),
  card: (used) => power.card(used),
  placement: (p) => void showPlacement(p),
  work(w) {
    if (w === 'begin') power.begin()
    else if (w === 'end') power.end()
    else power.pause(w === 'pause')
  }
})
const changed = (id: string): Speaker[] => {
  const speakers = store.speakers(id)
  push('speakers', { id, speakers })
  return speakers
}

/** Translates glossary terms. A lecture ends it, because both require the same device. */
let termTranslator: Translator | null = null
/** The data folder is being moved; nothing may be written to it. */
let moving = false

async function translateTerms(terms: GlossaryTerm[]): Promise<GlossaryTerm[]> {
  const s = getSettings()
  const tier = await resolveTier(s)
  const { models } = ensureDataDirs()
  const id = [TIERS[tier].models.mt, 'mt-l', 'mt-m', 'mt-s'].find((m) => isInstalled(models, model(m)))
  if (!id) throw new Error('model-missing')
  // A lecture requires the memory and computing time of the same device.
  if (runner.sessionId) throw new Error('busy')
  await profiles.ready
  const gpu = TIERS[tier].gpu ? cardOf(await detectHardware()) : null
  const libraries = cuda.active
  const mt = new Translator({
    helperPath: bin('bin', 'lecturiend-helper.exe'),
    serverPath: join(engines.runtime.llama, 'llama-server.exe'),
    modelPath: modelPath(models, id),
    device: libraries ? translatorDevice(gpu, 'cuda', libraries.llama) : translatorDevice(gpu, 'vulkan', null),
    threads: profiles.threads,
    srcLang: s.srcLang,
    tgtLang: s.tgtLang,
    onRestart: () => {},
    onFatal: () => {}
  })
  termTranslator = mt
  try {
    await mt.start()
    // The remaining terms indicate the subject area to the model.
    const background = terms.slice(0, 40).map((t) => t.src).join(', ')
    const out: GlossaryTerm[] = []
    let failed = 0
    for (const t of terms) {
      if (t.tgt) out.push(t)
      else {
        // A term that cannot be translated remains empty and does not affect the others.
        const tgt = await mt.translate({ text: t.src, background, terms: [] }).catch((e) => {
          if (++failed > 3) throw e
          return ''
        })
        const short = tgt.replace(/[。.]$/, '')
        out.push({ src: t.src, tgt: short.length <= 60 ? short : '' })
      }
    }
    return out
  } finally {
    termTranslator = null
    mt.stop()
  }
}

/** Files exported by the application. Renderers may only reveal these in Explorer. */
const exported = new Set<string>()

const api: Api = {
  async snapshot() {
    const settings = getSettings()
    return {
      settings,
      version: app.getVersion(),
      sessionId: runner.completing ? null : runner.sessionId,
      ...runner.now,
      power: power.reading,
      engineInUse: engines.status,
      cuda: cuda.status,
      update: updater.status,
      acceleration,
      overlayVisible: overlayVisible(),
      look: look(),
      tier: await resolveTier(settings)
    }
  },
  async setSettings(patch) {
    const { dataDir: _ignored, ...safe } = patch
    const before = getSettings()
    const s = saveSettings(safe)
    if (patch.theme) applyTheme(s)
    if (patch.overlay) applyOverlay(s)
    if (s.power !== before.power) power.enable(s.power)
    if (s.audioKind !== before.audioKind || s.micId !== before.micId || s.loopbackId !== before.loopbackId) runner.updateAudio(s)
    push('settings', s)
    return s
  },
  async devices() {
    const { stdout } = await run(bin('bin', 'lecturiend-helper.exe'), ['list'], { windowsHide: true, encoding: 'utf8', timeout: 10_000 })
    return JSON.parse(stdout) as AudioDevice[]
  },
  hardware: () => detectHardware(),
  async runtimeProfile() {
    await profiles.ready
    return profiles.current
  },
  async renewProfile() {
    await profiles.ready
    return power.during(profiles.renew())
  },
  async chooseDataDir() {
    if (runner.sessionId || downloader.active) return null
    const s = getSettings()
    const r = await dialog.showOpenDialog(mainWindow()!, { properties: ['openDirectory', 'createDirectory'], defaultPath: s.dataDir })
    if (r.canceled || !r.filePaths[0] || resolve(r.filePaths[0]) === resolve(s.dataDir)) return null
    const to = ownFolder(r.filePaths[0])
    const known = existsSync(join(to, 'lecturiend.db'))
    // A lecture may have started while the dialog was open.
    const done = await runner.alone(async () => {
      if (downloader.active) return false
      moving = true
      store.close()
      let move: Awaited<ReturnType<typeof moveData>> | null = null
      try {
        if (!known) move = await moveData(s.dataDir, to)
        saveDataDir(to)
        openStore()
      } catch (e) {
        log('move', e)
        // The actual location of the files is authoritative. If they cannot be moved back, the application keeps
        // using the new folder.
        const back = await (move?.undo() ?? Promise.resolve()).then(() => true, (x) => (log('move', x), false))
        saveDataDir(back ? s.dataDir : to)
        openStore()
        throw e
      }
      await move?.commit()
      return true
    }).finally(() => (moving = false))
    if (!done) return null
    push('settings', getSettings())
    return getSettings()
  },
  async modelStatus() {
    return modelStatus(ensureDataDirs().models, getSettings().srcLang)
  },
  async downloadModels(tier) {
    if (moving) return false
    const { models } = ensureDataDirs()
    return power.during(downloader.run(models, missingFor(models, tier, true, getSettings().srcLang), getSettings().useMirror, (p) => push('download', p)))
  },
  async cancelDownload() {
    downloader.cancel()
  },
  async removeModel(id) {
    if (!runner.sessionId && !downloader.active) await removeModel(ensureDataDirs().models, id)
  },
  startSession(title) {
    termTranslator?.stop()
    return runner.start(getSettings(), String(title).slice(0, 200))
  },
  async pauseSession() {
    runner.pause()
  },
  async resumeSession() {
    runner.resume()
  },
  stopSession: () => runner.stop(),
  deferSession: () => runner.defer(),
  async completeSession(id) {
    runner.complete(id)
  },
  async importMedia(paths) {
    let files = paths
    if (!files) {
      const r = await dialog.showOpenDialog(mainWindow()!, {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Audio, Video', extensions: MEDIA_EXTENSIONS }, { name: '*', extensions: ['*'] }]
      })
      files = r.canceled ? [] : r.filePaths
    }
    if (!Array.isArray(files) || files.some((f) => typeof f !== 'string')) return
    runner.import(files.filter((f) => existsSync(f) && statSync(f).isFile()))
  },
  async sessions(query) {
    return store.sessions(String(query))
  },
  async segments(id) {
    return store.segments(id)
  },
  async renameSession(id, title) {
    store.rename(id, String(title).slice(0, 200))
  },
  async deleteSession(id) {
    const redo = store.redo(id)
    if (runner.sessionId && (id === runner.sessionId || redo === runner.sessionId)) return
    runner.forget(id)
    if (redo) runner.forget(redo)
    store.deleteSession(id)
  },
  async editSegment(id, segment, change, seen) {
    return store.editSegment(id, segment, change, seen)
  },
  async gaps(id) {
    return store.gaps(id)
  },
  async restoreOriginal(id) {
    store.restoreOriginal(id)
    changed(id)
  },
  async redoSession(id) {
    runner.redo(id)
  },
  async cancelRedo(id) {
    const redo = store.redo(id)
    if (!redo || (redo === runner.sessionId && runner.completing)) return
    runner.forget(redo)
    store.deleteSession(redo)
  },
  async swapPrevious(id) {
    store.swapPrevious(id)
    changed(id)
  },
  async speakers(id) {
    return store.speakers(id)
  },
  async saveSpeaker(id, s) {
    store.saveSpeaker(id, s)
    return changed(id)
  },
  async mergeSpeakers(id, from, into) {
    store.mergeSpeakers(id, from, into, true)
    if (id === runner.sessionId) runner.merge(from, into)
    return changed(id)
  },
  async enrolSpeaker(id, speaker) {
    const p = store.enrol(id, speaker)
    changed(id)
    return p
  },
  async people() {
    return store.people()
  },
  async savePerson(p) {
    store.savePerson(p)
  },
  async deletePerson(id) {
    store.deletePerson(id)
  },
  async exportSession(id, format, mode) {
    const info = store.session(id)
    if (!info) return null
    const name = info.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim() || 'Lecturiend'
    const r = await dialog.showSaveDialog(mainWindow()!, {
      defaultPath: join(app.getPath('documents'), `${name.slice(0, 120)}.${format}`),
      filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    if (r.canceled || !r.filePath) return null
    // Write to a temporary file first: a full disk must neither leave a partial file nor destroy the existing one.
    const tmp = `${r.filePath}.${process.pid}.tmp`
    try {
      await writeFile(tmp, render(format, info, store.segments(id), mode, store.speakers(id), getSettings().uiLang), { flush: true })
      await rename(tmp, r.filePath)
    } catch (e) {
      await rm(tmp, { force: true })
      throw e
    }
    exported.add(r.filePath)
    return r.filePath
  },
  async glossaries() {
    return store.glossaries()
  },
  async saveGlossary(g) {
    store.saveGlossary(g)
    runner.updateTerms()
  },
  async deleteGlossary(id) {
    store.deleteGlossary(id)
    runner.updateTerms()
  },
  async termPacks() {
    const known = new Map(store.packs().map((p) => [p.id, p]))
    return TERM_PACKS.map((p) => known.get(p.id) ?? { id: p.id, enabled: false, terms: 0 })
  },
  async downloadPack(id) {
    try {
      const terms = await fetchPack(id, (pack, done) => push('pack', { id: pack, done }))
      const { zh, en } = TERM_PACKS.find((p) => p.id === id)!
      store.savePack(id, `${zh} / ${en}`, terms)
    } catch (e) {
      log('terms', e)
      throw e
    }
    runner.updateTerms()
  },
  async enablePack(id, enabled) {
    store.enablePack(id, enabled)
    runner.updateTerms()
  },
  async removePack(id) {
    store.removePack(id)
    runner.updateTerms()
  },
  async importTerms() {
    const r = await dialog.showOpenDialog(mainWindow()!, {
      properties: ['openFile'],
      filters: [{ name: 'CSV, TSV, TXT, MD, PDF, DOCX, PPTX', extensions: ['csv', 'tsv', 'txt', 'md', 'pdf', 'docx', 'pptx'] }]
    })
    const path = r.filePaths[0]
    if (r.canceled || !path) return null
    const ext = extname(path).toLowerCase()
    const name = basename(path, extname(path))
    const text = await readMaterial(path).catch((e) => {
      if (e instanceof MaterialError) return e
      throw e
    })
    if (typeof text !== 'string') return { kind: 'material', name, terms: [], problem: text.reason }
    if (['.csv', '.tsv', '.txt'].includes(ext)) {
      const terms = parseGlossary(text)
      const paired = terms.filter((t) => t.tgt).length
      const short = terms.filter((t) => t.src.length < 50).length
      // A .txt file may be a term list or lecture notes; the format is detected from its content.
      if (ext !== '.txt' || paired > terms.length * 0.6 || (terms.length > 2 && short === terms.length && text.length / terms.length < 40)) {
        return { kind: 'terms', name, terms: terms.slice(0, 2000) }
      }
    }
    // Prefer terms in the spoken language: Chinese ones for a lecture in Chinese. If there are none, use those of the
    // other language.
    const [here, other] = getSettings().srcLang === 'zh' ? [extractChineseTerms, extractTerms] : [extractTerms, extractChineseTerms]
    const found = here(text)
    return { kind: 'material', name, terms: (found.length ? found : other(text)).map((src) => ({ src, tgt: '' })) }
  },
  translateTerms: (terms) => power.during(translateTerms(terms)),
  async toggleOverlay(show) {
    return toggleOverlay(show)
  },
  async openLink(url) {
    if (/^https:\/\/(huggingface\.co|github\.com|data\.gov\.tw)\//.test(url)) await shell.openExternal(url)
  },
  async revealFile(path) {
    if (exported.has(path)) shell.showItemInFolder(path)
  },
  async openLogs() {
    log('app', `version ${app.getVersion()}, Windows ${os.release()}`)
    await shell.openPath(logDir())
  },
  async openLicenses() {
    await shell.openPath(bin('licenses', 'THIRD_PARTY_NOTICES.txt'))
  },
  checkUpdate: () => updater.check(),
  downloadUpdate: () => updater.download(),
  async cancelUpdate() {
    updater.cancel()
  },
  async installUpdate() {
    // Development builds are not installed.
    if (!app.isPackaged) return false
    termTranslator?.stop()
    // Neither a lecture nor a file may start between the check and the end of the application.
    return (
      (await runner.alone(async () => {
        if (downloader.active || moving || !(await updater.install())) return false
        app.quit()
        return true
      })) ?? false
    )
  },
  checkEngine: () => engines.check(),
  installEngine: () => power.during(engines.install()),
  async cancelEngine() {
    engines.cancel()
  },
  async applyEngine() {
    if (runner.sessionId || downloader.active) return false
    app.relaunch()
    app.quit()
    return true
  },
  async rollbackEngine() {
    termTranslator?.stop()
    return (await runner.alone(async () => (engines.rollback(), await cuda.boot(), true))) ?? false
  },
  checkCuda: () => cuda.check(),
  installCuda: () => power.during(cuda.install()),
  async cancelCuda() {
    cuda.cancel()
  },
  async retryCuda() {
    termTranslator?.stop()
    return (await runner.alone(() => power.during(cuda.retry()))) ?? false
  },
  async removeCuda() {
    termTranslator?.stop()
    return (await runner.alone(async () => (await cuda.remove(), true))) ?? false
  }
}

/** Serves recordings to the player with byte-range support, which enables seeking in long files. */
function serveRecording(req: Request): Response {
  const id = new URL(req.url).pathname.slice(1)
  let path: string
  try {
    path = store.audioPath(id)
  } catch {
    return new Response(null, { status: 400 })
  }
  if (!existsSync(path)) return new Response(null, { status: 404 })
  const { size } = statSync(path)
  if (!size) return new Response(null, { status: 404 })
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') ?? '')
  const from = m ? Number(m[1]) : 0
  if (from >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
  const to = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  if (to < from) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
  return new Response(Readable.toWeb(createReadStream(path, { start: from, end: to })) as ReadableStream, {
    status: m ? 206 : 200,
    headers: {
      'content-type': 'audio/wav',
      'accept-ranges': 'bytes',
      'content-length': String(to - from + 1),
      ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {})
    }
  })
}

/** Searches for updates if the user has enabled it. Downloads begin only if this has been enabled as well. */
async function updateAll(): Promise<void> {
  await updater.boot()
  const s = getSettings()
  if (!s.updateChecks) return
  await Promise.all([updater.check(), engines.check()])
  if (s.appDownloads && updater.status.state === 'available') await updater.download()
  if (s.engineDownloads && engines.status.update.state === 'available' && !engines.status.update.failedBefore) {
    // The test of a new engine requires computing time that a lecture needs.
    while (runner.sessionId) await new Promise((r) => setTimeout(r, 60_000))
    await power.during(engines.install())
  }
  // An installed component belongs to one engine. Its successor is part of the same decision of the user.
  await cuda.check()
  if (s.engineDownloads && cuda.status.installed && cuda.status.download.state === 'available') await power.during(cuda.install())
}

let leaving: 'no' | 'soon' | 'now' = 'no'
/** The application was started again while it was still completing a lecture without a window. */
let wanted = false

app.on('second-instance', () => {
  const w = mainWindow()
  if (!w) wanted = true
  if (w?.isMinimized()) w.restore()
  w?.focus()
})

async function start(): Promise<void> {
  Menu.setApplicationMenu(null)
  if (!(await openData())) return app.exit(0)
  protocol.handle('recording', serveRecording)
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  for (const [name, fn] of Object.entries(api)) {
    ipcMain.handle(name, async (e, ...args) => {
      if (!trusted(e)) throw new Error('not allowed')
      try {
        return await (fn as (...a: unknown[]) => unknown)(...args)
      } catch (error) {
        log(name, error)
        throw error
      }
    })
  }
  createMain(async () => !runner.recording || (await ask('leave', ['stop', 'stay'])) === 'stop', (visible) => power.show(visible))
  power.enable(getSettings().power)
  const engine = engines.boot()
  void power.during(Promise.all([cuda.boot(engine), profiles.boot(engine)])).then(() => {
    void updateAll()
  })
  setTimeout(() => void keepCopy(), 20_000)
  setInterval(() => void keepCopy(), 10 * 60_000)
}

if (first) {
  void app.whenReady().then(start).catch((e) => {
    log('start', e)
    dialog.showErrorBox('Lecturiend', String((e as Error).message))
    app.exit(1)
  })
}

app.on('before-quit', (e) => {
  if (leaving === 'now') return
  downloader.cancel()
  engines.cancel()
  cuda.cancel()
  updater.cancel()
  runner.close()
  if (!runner.sessionId) return
  // Block repeated quit requests until the last sentence has been saved.
  e.preventDefault()
  closeForGood()
  if (leaving === 'soon') return
  leaving = 'soon'
  // Complete the last sentence if possible within the time limit; otherwise the session can be completed later.
  const late = new Promise<void>((r) => setTimeout(r, 12_000))
  void Promise.race([runner.completing ? runner.defer() : runner.stop(), late])
    .then(() => runner.defer())
    .catch((x) => log('quit', x))
    .finally(() => {
      leaving = 'now'
      if (wanted) app.relaunch()
      app.quit()
    })
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => {
  power.stop()
  profiles.stop()
  // Flush all data before the process exits.
  try {
    store?.close()
  } catch {
    // The store was never opened or is already closed.
  }
})
