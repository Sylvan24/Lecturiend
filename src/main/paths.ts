import { app } from 'electron'
import { join } from 'node:path'

/**
 * Windows cannot load a DLL from app.asar. The speech library is therefore loaded from its unpacked copy; the engine
 * process inherits this variable.
 */
if (app.isPackaged) {
  process.env.TRANSCRIBE_LIBRARY = join(process.resourcesPath, 'app.asar.unpacked/node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/transcribe.dll')
}

/** Path of a bundled native file: next to the application when installed, in ./resources during development. */
export const bin = (...parts: string[]): string =>
  app.isPackaged ? join(process.resourcesPath, ...parts) : join(app.getAppPath(), 'resources', ...parts)
