import { existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { beforeUpdate, copyOf, NewerDatabase, Store } from './store'

/** Why the transcripts cannot be opened. */
export type Trouble =
  /** Written by a later version of the app. */
  | 'newer'
  /** Not a database any more, or parts of it are unreadable. */
  | 'damaged'
  /** Everything else: no permission, disk full, held by another program. Trying again may help. */
  | 'unavailable'

export function troubleOf(e: unknown): Trouble {
  if (e instanceof NewerDatabase) return 'newer'
  // SQLITE_CORRUPT and SQLITE_NOTADB; the higher bits say more about where.
  return [11, 26].includes(((e as { errcode?: number }).errcode ?? 0) & 0xff) ? 'damaged' : 'unavailable'
}

/** The newest copy that can stand in for a damaged database. */
export function copyFor(db: string): { path: string; at: number } | null {
  return [copyOf(db), beforeUpdate(db)]
    .filter((p) => existsSync(p))
    .map((path) => ({ path, at: statSync(path).mtimeMs }))
    .sort((a, b) => b.at - a.at)[0] ?? null
}

/** Puts the files of a damaged database out of the way under another name. They are never deleted. */
export function setAside(db: string, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  let aside = join(dirname(db), basename(db, '.db') + `.damaged-${stamp}.db`)
  for (let n = 2; existsSync(aside); n++) aside = join(dirname(db), basename(db, '.db') + `.damaged-${stamp}-${n}.db`)
  for (const end of ['', '-wal', '-shm']) if (existsSync(db + end)) renameSync(db + end, aside + end)
  return aside
}

/**
 * Takes the place of a damaged database: from the copy if there is one, else empty. Recordings that have no entry in it
 * come back as sessions that can be transcribed again.
 */
export function renew(db: string, audio: string, useCopy: boolean, title: (d: Date) => string, srcLang: string, tgtLang: string): { store: Store; aside: string; found: number } {
  const copy = useCopy ? copyFor(db) : null
  const aside = setAside(db)
  if (copy) renameSync(copy.path, db)
  try {
    const store = new Store(db, audio)
    return { store, aside, found: store.adoptRecordings(title, srcLang, tgtLang) }
  } catch (e) {
    // The copy is no better. Leave everything as it was found.
    if (copy) renameSync(db, copy.path)
    for (const end of ['', '-wal', '-shm']) rmSync(db + end, { force: true })
    for (const end of ['', '-wal', '-shm']) if (existsSync(aside + end)) renameSync(aside + end, db + end)
    throw e
  }
}
