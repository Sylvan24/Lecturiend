import { existsSync, readdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, rename, rm, statfs } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'

const DATABASE = ['lecturiend.db', 'lecturiend.db-wal', 'lecturiend.db-shm', 'lecturiend.backup.db', 'lecturiend.before-update.db']
const SPARE_BYTES = 200e6

export interface Move {
  /** Completes the move: removes the copied originals. */
  commit(): Promise<void>
  /** Reverts the move after a subsequent failure. */
  undo(): Promise<void>
}

const within = (outer: string, inner: string): boolean => {
  const r = relative(outer, inner)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}

/** All files individually, so that a failure can be reverted exactly. */
function listFiles(from: string, to: string): [string, string][] {
  const all: [string, string][] = []
  const add = (rel: string): void => {
    if (existsSync(join(from, rel))) all.push([join(from, rel), join(to, rel)])
  }
  DATABASE.forEach(add)
  for (const f of existsSync(from) ? readdirSync(from) : []) if (/^lecturiend\.damaged-.*\.db(-wal|-shm)?$/.test(f)) add(f)
  for (const d of ['recordings', 'models']) {
    if (!existsSync(join(from, d))) continue
    for (const f of readdirSync(join(from, d), { withFileTypes: true })) if (f.isFile()) add(join(d, f.name))
  }
  return all
}

/**
 * Moves the data folder. The operation either succeeds completely or leaves everything in place.
 *
 * On the same volume files are renamed, and renamed back after an error. Between volumes they are copied, and the
 * originals are kept until `commit`.
 */
export async function moveData(from: string, to: string): Promise<Move> {
  if (within(from, to) || within(to, from)) throw new Error('target-inside')
  // The target folder may already contain models. These are kept, and so are the identical ones in the old folder.
  const files = listFiles(from, to).filter(([, b]) => !(dirname(b) === join(to, 'models') && existsSync(b)))
  if (files.some(([, b]) => existsSync(b)) || (existsSync(join(to, 'recordings')) && readdirSync(join(to, 'recordings')).length)) throw new Error('target-not-empty')
  await mkdir(join(to, 'recordings'), { recursive: true })
  await mkdir(join(to, 'models'), { recursive: true })

  const moved: [string, string][] = []
  const back = async (): Promise<void> => {
    for (const [a, b] of moved.splice(0).reverse()) await rename(b, a)
  }
  try {
    for (const f of files) {
      await rename(...f)
      moved.push(f)
    }
    return { commit: async () => {}, undo: back }
  } catch (e) {
    await back()
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
  }

  const bytes = files.reduce((n, [a]) => n + statSync(a).size, 0)
  const disk = await statfs(to)
  if (disk.bavail * disk.bsize < bytes + SPARE_BYTES) throw new Error('disk-full')
  const undo = async (): Promise<void> => {
    for (const [, b] of moved.splice(0)) await rm(b, { force: true })
  }
  try {
    for (const f of files) {
      moved.push(f)
      await copyFile(...f)
      if (statSync(f[0]).size !== statSync(f[1]).size) throw new Error('copy-incomplete')
    }
  } catch (e) {
    await undo()
    throw e
  }
  return {
    undo,
    commit: async () => {
      // A file that cannot be removed is a redundant copy, not a loss.
      for (const [a] of files) await rm(a, { force: true }).catch(() => {})
    }
  }
}
