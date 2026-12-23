import { app } from 'electron'
import { join } from 'node:path'

/** Bundled native files: next to the app when installed, in ./resources during development. */
export const bin = (...parts: string[]): string =>
  app.isPackaged ? join(process.resourcesPath, ...parts) : join(app.getAppPath(), 'resources', ...parts)
