import { app } from 'electron'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { clean, textOf } from '../shared/clean-log'

const MAX_BYTES = 1e6

export const logDir = (): string => join(app.getPath('userData'), 'logs')

/**
 * Local error log that the user can view or attach to a report. It contains component names, error codes and
 * technical messages. Transcript content, titles, file names and the home directory are never logged.
 */
export function log(part: string, what: unknown): void {
  const line = `${new Date().toISOString()} ${part}: ${clean(textOf(what), os.homedir())}\n`
  if (!app.isPackaged) process.stderr.write(line)
  try {
    mkdirSync(logDir(), { recursive: true })
    const file = join(logDir(), 'lecturiend.log')
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, join(logDir(), 'lecturiend.old.log'))
    } catch {
      // No log file exists yet.
    }
    appendFileSync(file, line)
  } catch {
    // Logging is optional; the application continues without it.
  }
}
