import { app } from 'electron'
import { join } from 'node:path'

/**
 * Windows cannot load a DLL from inside app.asar. Point the speech library at its
 * unpacked copy; the engine process inherits this variable.
 */
if (app.isPackaged) {
  process.env.TRANSCRIBE_LIBRARY = join(process.resourcesPath, 'app.asar.unpacked/node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/transcribe.dll')
}

/** Bundled native files: next to the app when installed, in ./resources during development. */
export const bin = (...parts: string[]): string =>
  app.isPackaged ? join(process.resourcesPath, ...parts) : join(app.getAppPath(), 'resources', ...parts)
