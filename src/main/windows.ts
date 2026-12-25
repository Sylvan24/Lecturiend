import { app, BrowserWindow, nativeTheme, powerMonitor, screen, shell, systemPreferences } from 'electron'
import os from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Look, PushEvents } from '../shared/api'
import type { Settings } from '../shared/types'
import { log } from './log'
import { getSettings, saveSettings } from './settings'

let main: BrowserWindow | null = null
let overlay: BrowserWindow | null = null
/** Allows the main window to close without confirmation. */
let sure = false

export const closeForGood = (): void => void (sure = true)

export const mainWindow = (): BrowserWindow | null => main
export const overlayVisible = (): boolean => overlay !== null && !overlay.isDestroyed()

export function push<K extends keyof PushEvents>(channel: K, data: PushEvents[K]): void {
  // Input levels arrive several times per second and are displayed only in the main window.
  const level = channel === 'engine' && (data as PushEvents['engine']).type === 'level'
  for (const w of [main, overlay]) {
    if (!w || w.isDestroyed() || w.webContents.isDestroyed()) continue
    if ((level || channel === 'power') && (w === overlay || w.isMinimized() || !w.isVisible())) continue
    w.webContents.send(channel, data)
  }
}

/** Verifies that a request originates from the top-level frame of a page of this application. */
export function trusted(e: Electron.IpcMainInvokeEvent): boolean {
  const f = e.senderFrame
  if (!f || f.parent) return false
  const dev = process.env.ELECTRON_RENDERER_URL
  if (dev && !app.isPackaged && f.url.startsWith(dev)) return true
  return f.url.startsWith(pathToFileURL(join(import.meta.dirname, '../renderer')).href + '/')
}

const prefs = { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }

function load(w: BrowserWindow, page: string): void {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/(huggingface\.co|github\.com)\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  // The engine and the transcript live in other processes, so a crashed page can simply be reloaded.
  let crashes: number[] = []
  w.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || w.isDestroyed()) return
    log('window', `${page}: ${d.reason} ${d.exitCode}`)
    crashes = [...crashes.filter((t) => t > Date.now() - 60_000), Date.now()]
    // Reload immediately after the first failure, then with increasing delays. Reloading never stops, because the
    // user has no other access to the session.
    setTimeout(() => !w.isDestroyed() && w.webContents.reload(), crashes.length > 3 ? 15_000 : 300)
  })
  w.webContents.on('unresponsive', () => log('window', `${page}: not responding`))
  // Navigation and embedded web views are not used and therefore blocked.
  w.webContents.on('will-attach-webview', (e) => e.preventDefault())
  const dev = process.env.ELECTRON_RENDERER_URL
  if (dev && !app.isPackaged) void w.loadURL(`${dev}/${page}`)
  else void w.loadFile(join(import.meta.dirname, '../renderer', page))
}

const dark = (): boolean => nativeTheme.shouldUseDarkColors
/** Mica requires Windows 11 22H2. Older systems receive an opaque window. */
const mica = Number(os.release().split('.')[2]) >= 22621
const solid = (): string => (dark() ? '#202020' : '#f3f3f3')
export const look = (): Look => ({ accent: `#${systemPreferences.getAccentColor().slice(0, 6)}`, mica, calm: powerMonitor.isOnBatteryPower() })

const barColors = (): { color: string; symbolColor: string; height: number } => ({
  color: '#00000000',
  symbolColor: dark() ? '#ffffff' : '#1b1b1b',
  height: 40
})

export function applyTheme(s: Settings): void {
  nativeTheme.themeSource = s.theme
  main?.setTitleBarOverlay(barColors())
  if (!mica) main?.setBackgroundColor(solid())
}

export function createMain(mayClose: () => Promise<boolean>, onVisible: (visible: boolean) => void): BrowserWindow {
  nativeTheme.themeSource = getSettings().theme
  main = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'Lecturiend',
    ...(mica ? { backgroundMaterial: 'mica' as const, backgroundColor: '#00000000' } : { backgroundColor: solid() }),
    titleBarStyle: 'hidden',
    titleBarOverlay: barColors(),
    webPreferences: prefs
  })
  nativeTheme.on('updated', () => main && !main.isDestroyed() && main.setTitleBarOverlay(barColors()))
  systemPreferences.on('accent-color-changed', () => push('look', look()))
  powerMonitor.on('on-battery', () => push('look', look()))
  powerMonitor.on('on-ac', () => push('look', look()))
  main.once('ready-to-show', () => main?.show())
  for (const e of ['show', 'restore'] as const) main.on(e as 'show', () => onVisible(true))
  for (const e of ['hide', 'minimize', 'closed'] as const) main.on(e as 'hide', () => onVisible(false))
  let asking = false
  main.on('close', (e) => {
    if (sure) return
    e.preventDefault()
    if (asking) return
    asking = true
    void mayClose()
      .then((yes) => {
        sure = yes
        if (yes) main?.close()
      })
      .finally(() => (asking = false))
  })
  // Windows is shutting down; do not ask for confirmation.
  main.on('query-session-end', () => void (sure = true))
  main.on('closed', () => {
    main = null
    overlay?.destroy()
  })
  load(main, 'index.html')
  return main
}

function onScreen(b: Electron.Rectangle): boolean {
  const a = screen.getDisplayMatching(b).workArea
  return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y < a.y + a.height - 40 && b.y > a.y - 20
}

/** Keeps the overlay on a visible display, even after a monitor has been disconnected. */
function overlayBounds(): Electron.Rectangle {
  const saved = getSettings().overlay.bounds
  if (saved && onScreen(saved)) return saved
  const a = screen.getPrimaryDisplay().workArea
  const width = Math.min(1100, a.width - 80)
  return { width, height: 210, x: a.x + Math.round((a.width - width) / 2), y: a.y + a.height - 240 }
}

export function toggleOverlay(show = !overlayVisible()): boolean {
  // Destroy the window instead of hiding it: a hidden page would continue to render every caption.
  if (!show) {
    overlay?.destroy()
    return false
  }
  if (!overlay || overlay.isDestroyed()) {
    overlay = new BrowserWindow({
      ...overlayBounds(),
      minWidth: 320,
      minHeight: 90,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: true,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      title: 'Lecturiend captions',
      webPreferences: { ...prefs, backgroundThrottling: false }
    })
    overlay.setAlwaysOnTop(true, 'screen-saver')
    overlay.once('ready-to-show', () => overlay?.showInactive())
    let timer: NodeJS.Timeout | undefined
    const remember = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (overlay && !overlay.isDestroyed()) push('settings', saveSettings({ overlay: { ...getSettings().overlay, bounds: overlay.getBounds() } }))
      }, 400)
    }
    // A display was disconnected or resized; move the overlay back into the visible area.
    const settle = (): void => {
      if (!overlay || overlay.isDestroyed()) return
      const now = overlay.getBounds()
      if (!onScreen(now)) overlay.setBounds(overlayBounds())
    }
    const events = ['display-removed', 'display-metrics-changed'] as const
    for (const e of events) screen.on(e as 'display-removed', settle)
    overlay.on('move', remember)
    overlay.on('resize', remember)
    overlay.on('closed', () => {
      clearTimeout(timer)
      for (const e of events) screen.off(e as 'display-removed', settle)
      overlay = null
      push('overlay', false)
    })
    load(overlay, 'overlay.html')
  } else overlay.showInactive()
  applyOverlay(getSettings())
  push('overlay', true)
  return true
}

export function applyOverlay(s: Settings): void {
  overlay?.setIgnoreMouseEvents(s.overlay.clickThrough, { forward: true })
}
