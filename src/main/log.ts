import { app } from 'electron'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { clean, textOf } from '../shared/clean-log'

const MAX_BYTES = 1e6

export const logDir = (): string => join(app.getPath('userData'), 'logs')

/**
 * A short record of failures on this computer, for the user to look at or attach to a report. Never what was said, titles
 * or names of files: only parts of the program, codes and technical messages, with the home folder left out.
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
      // There is none yet.
    }
    appendFileSync(file, line)
  } catch {
    // Without a log the app still works.
  }
}
