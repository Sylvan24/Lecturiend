import { app, dialog, ipcMain, Menu, net, protocol, session, shell } from 'electron'
import { execFile } from 'node:child_process'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { cp, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import type { Api } from '../shared/api'
import { TIERS } from '../shared/catalog'
import type { AudioDevice, GlossaryTerm, Speaker } from '../shared/types'
import { Translator } from '../engine/translator'
import { MEDIA_EXTENSIONS } from './decode'
import { render } from './exporters'
import { detectHardware } from './hardware'
import { extractTerms, parseGlossary, readMaterial } from './materials'
import { Downloader, isInstalled, missingFor, modelPath, modelStatus, removeModel } from './models'
import { bin } from './paths'
import { resolveTier, SessionRunner } from './session'
import { ensureDataDirs, getSettings, saveSettings } from './settings'
import { Store } from './store'
import { applyOverlay, applyTheme, createMain, look, mainWindow, overlayVisible, push, toggleOverlay } from './windows'
import { model } from '../shared/catalog'

const run = promisify(execFile)

if (process.env.LECTURIEND_USER_DATA) app.setPath('userData', resolve(process.env.LECTURIEND_USER_DATA))
if (!app.requestSingleInstanceLock()) app.quit()
protocol.registerSchemesAsPrivileged([{ scheme: 'recording', privileges: { stream: true, supportFetchAPI: true } }])

let store: Store
const openStore = (): void => {
  const d = ensureDataDirs()
  store = new Store(d.db, d.audio)
}
const downloader = new Downloader()
const runner = new SessionRunner(() => store, {
  engine: (e) => push('engine', e),
  session: (id) => push('session', id),
  speakers: (id, speakers) => push('speakers', { id, speakers }),
  completion: (c) => push('completion', c)
})
const changed = (id: string): Speaker[] => {
  const speakers = store.speakers(id)
  push('speakers', { id, speakers })
  return speakers
}

/** Move everything to a new folder. The old copy is only removed after the new one is complete. */
async function moveData(from: string, to: string): Promise<void> {
  const names = ['models', 'recordings', 'lecturiend.db', 'lecturiend.db-wal', 'lecturiend.db-shm']
  // Check everything first, so a conflict never leaves half of the data moved.
  if (names.some((n) => n !== 'models' && existsSync(join(from, n)) && existsSync(join(to, n)))) throw new Error('target-not-empty')
  for (const name of names) {
    const a = join(from, name)
    const b = join(to, name)
    if (!existsSync(a)) continue
    if (existsSync(b)) continue // the new folder already has models; keep both
    try {
      await rename(a, b)
    } catch {
      await cp(a, b, { recursive: true, errorOnExist: true, force: false })
      await rm(a, { recursive: true, force: true })
    }
  }
}

async function translateTerms(terms: GlossaryTerm[]): Promise<GlossaryTerm[]> {
  const s = getSettings()
  const tier = await resolveTier(s)
  const { models } = ensureDataDirs()
  const id = [TIERS[tier].models.mt, 'mt-l', 'mt-m', 'mt-s'].find((m) => isInstalled(models, model(m)))
  if (!id) throw new Error('model-missing')
  const gpu = TIERS[tier].gpu ? (await detectHardware()).gpus.findIndex((g) => !g.integrated) : -1
  const mt = new Translator({
    helperPath: bin('bin', 'lecturiend-helper.exe'),
    serverPath: bin('llama', 'llama-server.exe'),
    modelPath: modelPath(models, id),
    device: gpu >= 0 ? 'Vulkan0' : null,
    threads: Math.max(2, Math.floor(os.availableParallelism() / 3)),
    srcLang: s.srcLang,
    tgtLang: s.tgtLang,
    onRestart: () => {},
    onFatal: () => {}
  })
  try {
    await mt.start()
    // The other terms tell the model which discipline it is in.
    const background = terms.slice(0, 40).map((t) => t.src).join(', ')
    const out: GlossaryTerm[] = []
    for (const t of terms) {
      const tgt = t.tgt || (await mt.translate({ text: t.src, background, terms: [] })).replace(/[。.]$/, '')
      out.push({ src: t.src, tgt: tgt.length <= 60 ? tgt : '' })
    }
    return out
  } finally {
    mt.stop()
  }
}

const api: Api = {
  async snapshot() {
    const settings = getSettings()
    return {
      settings,
      version: app.getVersion(),
      sessionId: runner.completing ? null : runner.sessionId,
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
    if (s.audioKind !== before.audioKind || s.micId !== before.micId || s.loopbackId !== before.loopbackId) runner.updateAudio(s)
    push('settings', s)
    return s
  },
  async devices() {
    const { stdout } = await run(bin('bin', 'lecturiend-helper.exe'), ['list'], { windowsHide: true, encoding: 'utf8' })
    return JSON.parse(stdout) as AudioDevice[]
  },
  hardware: detectHardware,
  async chooseDataDir() {
    if (runner.sessionId || downloader.active) return null
    const s = getSettings()
    const r = await dialog.showOpenDialog(mainWindow()!, { properties: ['openDirectory', 'createDirectory'], defaultPath: s.dataDir })
    if (r.canceled || !r.filePaths[0] || resolve(r.filePaths[0]) === resolve(s.dataDir)) return null
    const picked = r.filePaths[0]
    // Use a folder of our own unless the user picked an existing Lecturiend folder.
    const to = existsSync(join(picked, 'models')) || /lecturiend/i.test(basename(picked)) ? picked : join(picked, 'LecturiendData')
    const known = existsSync(join(to, 'lecturiend.db'))
    store.close()
    try {
      if (!known) {
        const { mkdir } = await import('node:fs/promises')
        await mkdir(to, { recursive: true })
        await moveData(s.dataDir, to)
      }
      saveSettings({ dataDir: to })
    } finally {
      openStore()
    }
    push('settings', getSettings())
    return getSettings()
  },
  async modelStatus() {
    return modelStatus(ensureDataDirs().models, getSettings().srcLang)
  },
  async downloadModels(tier) {
    const { models } = ensureDataDirs()
    return downloader.run(models, missingFor(models, tier, true, getSettings().srcLang), getSettings().useMirror, (p) => push('download', p))
  },
  async cancelDownload() {
    downloader.cancel()
  },
  async removeModel(id) {
    if (!runner.sessionId && !downloader.active) await removeModel(ensureDataDirs().models, id)
  },
  startSession: (title) => runner.start(getSettings(), String(title).slice(0, 200)),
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
  async editSegment(id, segment, change) {
    store.editSegment(id, segment, change)
    return store.segments(id)
  },
  async redoSession(id) {
    runner.redo(id)
  },
  async cancelRedo(id) {
    const redo = store.redo(id)
    if (!redo || redo === runner.sessionId) return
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
      defaultPath: join(app.getPath('documents'), `${name}.${format}`),
      filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    if (r.canceled || !r.filePath) return null
    await writeFile(r.filePath, render(format, info, store.segments(id), mode, store.speakers(id), getSettings().uiLang))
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
  async importTerms() {
    const r = await dialog.showOpenDialog(mainWindow()!, {
      properties: ['openFile'],
      filters: [{ name: 'CSV, TSV, TXT, MD, PDF, DOCX, PPTX', extensions: ['csv', 'tsv', 'txt', 'md', 'pdf', 'docx', 'pptx'] }]
    })
    const path = r.filePaths[0]
    if (r.canceled || !path) return null
    const ext = extname(path).toLowerCase()
    const name = basename(path, extname(path))
    const text = await readMaterial(path)
    if (['.csv', '.tsv', '.txt'].includes(ext)) {
      const terms = parseGlossary(text)
      const paired = terms.filter((t) => t.tgt).length
      const short = terms.filter((t) => t.src.length < 50).length
      // A .txt may be a term list or lecture notes; look at its shape.
      if (ext !== '.txt' || paired > terms.length * 0.6 || (terms.length > 2 && short === terms.length && text.length / terms.length < 40)) {
        return { kind: 'terms', name, terms: terms.slice(0, 2000) }
      }
    }
    return { kind: 'material', name, terms: extractTerms(text).map((src) => ({ src, tgt: '' })) }
  },
  translateTerms,
  async toggleOverlay(show) {
    return toggleOverlay(show)
  },
  async openLink(url) {
    if (/^https:\/\/(huggingface\.co|github\.com)\//.test(url)) await shell.openExternal(url)
  },
  async revealFile(path) {
    shell.showItemInFolder(path)
  },
  async checkUpdate() {
    try {
      const r = await net.fetch('https://api.github.com/repos/Sylvan24/Lecturiend/releases/latest', {
        headers: { accept: 'application/vnd.github+json' }
      })
      if (!r.ok) return { status: 'error' }
      const version = ((await r.json()) as { tag_name: string }).tag_name.replace(/^v/, '')
      const newer = version.localeCompare(app.getVersion(), undefined, { numeric: true }) > 0
      return { status: newer ? 'available' : 'latest', version }
    } catch {
      return { status: 'error' }
    }
  }
}

/** Serves recordings to the player with byte ranges, so seeking works in long files. */
function serveRecording(req: Request): Response {
  const id = new URL(req.url).pathname.slice(1)
  let path: string
  try {
    path = store.audioPath(id)
  } catch {
    return new Response(null, { status: 400 })
  }
  if (!existsSync(path)) return new Response(null, { status: 404 })
  const size = statSync(path).size
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') ?? '')
  const from = m ? Math.min(Number(m[1]), size - 1) : 0
  const to = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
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

app.on('second-instance', () => {
  const w = mainWindow()
  if (w?.isMinimized()) w.restore()
  w?.focus()
})

void app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  openStore()
  protocol.handle('recording', serveRecording)
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  for (const [name, fn] of Object.entries(api)) {
    ipcMain.handle(name, (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args))
  }
  createMain()
})

let quitting = false
app.on('before-quit', (e) => {
  downloader.cancel()
  runner.close()
  if (runner.sessionId && !quitting) {
    e.preventDefault()
    quitting = true
    // Finish the last sentence if that is quick; otherwise the session can be completed next time.
    const late = new Promise<void>((r) => setTimeout(r, 12_000))
    void Promise.race([runner.completing ? runner.defer() : runner.stop(), late])
      .then(() => runner.defer())
      .finally(() => app.quit())
  }
})
app.on('window-all-closed', () => app.quit())
