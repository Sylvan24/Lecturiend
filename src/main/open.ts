import { existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, parse } from 'node:path'
import { beforeUpdate, copyOf, NewerDatabase, Store } from './store'

/** Reason why the database cannot be opened. */
export type Trouble =
  /** Created by a later version of the application. */
  | 'newer'
  /** Not a database, or partially unreadable. */
  | 'damaged'
  /** Any other error, such as missing permissions, a full disk or a lock held by another program. Retrying may help. */
  | 'unavailable'

export function troubleOf(e: unknown): Trouble {
  if (e instanceof NewerDatabase) return 'newer'
  // SQLITE_CORRUPT and SQLITE_NOTADB; the higher bits contain the extended error code.
  return [11, 26].includes(((e as { errcode?: number }).errcode ?? 0) & 0xff) ? 'damaged' : 'unavailable'
}

/**
 * State of the configured data folder. If only the folder is missing, it was deleted and the application starts like a
 * new installation. If the drive is missing, it may be disconnected and still contain the recordings.
 */
export function folderState(dir: string): 'present' | 'absent' | 'offline' {
  if (existsSync(dir)) return 'present'
  return existsSync(parse(dir).root) ? 'absent' : 'offline'
}

/** Most recent backup that can replace a damaged database. */
export function copyFor(db: string): { path: string; at: number } | null {
  return [copyOf(db), beforeUpdate(db)]
    .filter((p) => existsSync(p))
    .map((path) => ({ path, at: statSync(path).mtimeMs }))
    .sort((a, b) => b.at - a.at)[0] ?? null
}

/** Renames the files of a damaged database. They are never deleted. */
export function setAside(db: string, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  let aside = join(dirname(db), basename(db, '.db') + `.damaged-${stamp}.db`)
  for (let n = 2; existsSync(aside); n++) aside = join(dirname(db), basename(db, '.db') + `.damaged-${stamp}-${n}.db`)
  for (const end of ['', '-wal', '-shm']) if (existsSync(db + end)) renameSync(db + end, aside + end)
  return aside
}

/**
 * Replaces a damaged database with the backup, if available, or an empty one. Recordings without an entry are
 * restored as sessions that can be transcribed again.
 */
export function renew(db: string, audio: string, useCopy: boolean, title: (d: Date) => string, srcLang: string, tgtLang: string): { store: Store; aside: string; found: number } {
  const copy = useCopy ? copyFor(db) : null
  const aside = setAside(db)
  if (copy) renameSync(copy.path, db)
  try {
    const store = new Store(db, audio)
    return { store, aside, found: store.adoptRecordings(title, srcLang, tgtLang) }
  } catch (e) {
    // The backup is damaged as well. Restore the original state.
    if (copy) renameSync(db, copy.path)
    for (const end of ['', '-wal', '-shm']) rmSync(db + end, { force: true })
    for (const end of ['', '-wal', '-shm']) if (existsSync(aside + end)) renameSync(aside + end, db + end)
    throw e
  }
}
