import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { BUILTIN_GLOSSARIES } from '../shared/glossaries'
import { EDITED_SPK, EDITED_SRC, EDITED_TGT, mergeTranscripts, type Merged } from './merge'
import type { Gap, Glossary, GlossaryTerm, Person, Role, Segment, SessionInfo, Speaker } from '../shared/types'

type Row = Record<string, string | number | null>

const toBlob = (pcm: Int16Array): Uint8Array => new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
const toPcm = (b: Uint8Array): Int16Array => new Int16Array(new Uint8Array(b).buffer)

function readTerms(json: string): GlossaryTerm[] {
  try {
    const all = JSON.parse(json) as GlossaryTerm[]
    return all.filter((t) => typeof t.src === 'string' && typeof t.tgt === 'string')
  } catch {
    return []
  }
}

const CAPTION = 'id, t0, t1, src, tgt, done, spk, mixed, edited'
const toSegment = (r: Row): Segment => ({
  id: r.id as number,
  t0: r.t0 as number,
  t1: r.t1 as number,
  src: r.src as string,
  tgt: r.tgt as string,
  done: r.done === 1,
  spk: (r.spk as number | null) ?? undefined,
  mixed: r.mixed === 1,
  edited: r.edited as number
})

/** Schema version, stored in `PRAGMA user_version`. Increment it with every change in `migrate`. */
export const SCHEMA = 1
const TERM_MAX = 200
const TERMS_MAX = 5000
/** Prefix of downloaded term lists in the table of glossaries. */
const PACK = 'pack:'

const HAN = /[\u3400-\u9fff]/

/** Term lists are written from English to Chinese. They are reversed for a lecture in Chinese, and vice versa. */
function directed(t: GlossaryTerm, srcLang: string): GlossaryTerm {
  const reversed = srcLang === 'zh' ? !HAN.test(t.src) && HAN.test(t.tgt) : HAN.test(t.src) && !!t.tgt && !HAN.test(t.tgt)
  return reversed ? { ...t, src: t.tgt, tgt: t.src } : t
}

/** The database was created by a later version and may contain data that this version would lose. */
export class NewerDatabase extends Error {}

/** Daily backup and the copy taken before the last schema migration. Neither may contain data that the user has deleted. */
export const copyOf = (path: string): string => path.replace(/\.db$/, '.backup.db')
export const beforeUpdate = (path: string): string => path.replace(/\.db$/, '.before-update.db')

/**
 * Persistent storage for transcripts and glossaries in a single SQLite file. Every caption is saved as soon as it is
 * created.
 */
export class Store {
  private readonly db: DatabaseSync
  private copying: Promise<void> | null = null
  private closed = false

  constructor(
    private readonly path: string,
    private readonly audioDir: string
  ) {
    const existed = existsSync(path)
    this.db = new DatabaseSync(path)
    try {
      const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
      if (version > SCHEMA) throw new NewerDatabase(`layout ${version}`)
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON')
      if (version < SCHEMA) {
        // The migration requires a backup. If it cannot be created, the error is reported and the schema remains
        // unchanged.
        if (existed) this.copyNow(beforeUpdate(path))
        this.atomically(() => {
          this.migrate()
          this.db.exec(`PRAGMA user_version = ${SCHEMA}`)
        })
      }
      this.recover()
    } catch (e) {
      this.db.close()
      throw e
    }
  }

  /** Migrates any earlier schema to the current one within a single transaction. */
  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, started_at INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0, src_lang TEXT NOT NULL, tgt_lang TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS segments (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        id INTEGER NOT NULL, t0 INTEGER NOT NULL, t1 INTEGER NOT NULL,
        src TEXT NOT NULL, tgt TEXT NOT NULL, PRIMARY KEY (session_id, id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS glossaries (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL, terms TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS builtin_state (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT, enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL, sample BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS speakers (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', role TEXT, seen INTEGER NOT NULL DEFAULT 0,
        person_id TEXT REFERENCES people(id) ON DELETE SET NULL, sample BLOB, PRIMARY KEY (session_id, id)
      );
    `)
    this.addColumn('segments', 'done', 'INTEGER NOT NULL DEFAULT 1')
    this.addColumn('segments', 'spk', 'INTEGER')
    this.addColumn('segments', 'mixed', 'INTEGER NOT NULL DEFAULT 0')
    this.addColumn('sessions', 'processed_ms', 'INTEGER NOT NULL DEFAULT 0')
    this.addColumn('sessions', 'incomplete', 'INTEGER NOT NULL DEFAULT 0')
    this.addColumn('sessions', 'keep_audio', 'INTEGER NOT NULL DEFAULT 1')
    // User edits, protected from later passes. Unknown (null) for transcripts created before this column existed.
    this.addColumn('sessions', 'old_edits', 'INTEGER NOT NULL DEFAULT 0')
    if (this.addColumn('segments', 'edited', 'INTEGER NOT NULL DEFAULT 0')) this.db.exec('UPDATE sessions SET old_edits = 1')
    this.addColumn('speakers', 'fixed', 'INTEGER NOT NULL DEFAULT 0')
    // Second transcription in progress: a hidden session that refers to the recording of the original.
    this.addColumn('sessions', 'redo_of', 'TEXT REFERENCES sessions(id) ON DELETE CASCADE')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS previous (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, made_at INTEGER NOT NULL,
        segments TEXT NOT NULL, speakers TEXT NOT NULL
      )`)
    // Media file whose audio still has to be extracted; NULL once the working copy is complete.
    this.addColumn('sessions', 'import_path', 'TEXT')
    this.db.exec(`
      -- The transcript as it was before anything replaced it, where nobody knows what the user had corrected in it.
      CREATE TABLE IF NOT EXISTS originals (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, made_at INTEGER NOT NULL,
        segments TEXT NOT NULL, speakers TEXT NOT NULL
      );
      -- Where sound is missing from a recording because the device or the computer failed.
      CREATE TABLE IF NOT EXISTS gaps (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        at_ms INTEGER NOT NULL, lost_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS gaps_session ON gaps (session_id);
    `)
  }

  /**
   * Creates a complete copy in a single file. It is written under a temporary name first, so a partial copy never
   * carries the final name.
   */
  private copyNow(to: string): void {
    rmSync(to + '.tmp', { force: true })
    this.db.prepare('VACUUM INTO ?').run(to + '.tmp')
    renameSync(to + '.tmp', to)
  }

  /** Updates the backup incrementally. A damaged database must not overwrite an intact backup. */
  backup(): Promise<void> {
    return (this.copying ??= (async () => {
      const to = copyOf(this.path)
      const [state] = Object.values(this.db.prepare('PRAGMA quick_check(1)').get() as Row)
      if (state !== 'ok') throw new Error(`database damaged: ${state}`)
      rmSync(to + '.tmp', { force: true })
      try {
        await backup(this.db, to + '.tmp', { rate: 500 })
        if (this.closed) return rmSync(to + '.tmp', { force: true })
        renameSync(to + '.tmp', to)
      } catch (e) {
        rmSync(to + '.tmp', { force: true })
        if (!this.closed) throw e
      }
    })().finally(() => (this.copying = null)))
  }

  /** Whether the backup is older than the given age. */
  backupOlderThan(ms: number): boolean {
    const p = copyOf(this.path)
    return !existsSync(p) || Date.now() - statSync(p).mtimeMs > ms
  }

  /** Returns true if the column was added. */
  private addColumn(table: string, name: string, type: string): boolean {
    const has = (this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((c) => c.name === name)
    if (!has) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
    return !has
  }

  /** After a crash of the application, the duration of a session is known only from its recording. */
  private recover(): void {
    for (const { id } of this.db.prepare('SELECT id FROM sessions WHERE incomplete = 0 AND keep_audio = 0 AND redo_of IS NULL').all() as { id: string }[]) this.dropAudio(id)
    for (const { id } of this.db.prepare('SELECT id FROM sessions WHERE incomplete = 1 AND import_path IS NULL').all() as { id: string }[]) {
      const path = this.audioPath(id)
      if (existsSync(path)) this.setDuration(id, this.recordedMs(id))
      else this.db.prepare('UPDATE sessions SET incomplete = 0 WHERE id = ?').run(id)
    }
  }

  /** Restores recordings without a database entry as sessions that can be transcribed again. */
  adoptRecordings(title: (date: Date) => string, srcLang: string, tgtLang: string): number {
    let found = 0
    for (const f of readdirSync(this.audioDir)) {
      const id = /^([0-9a-f]{8}-[0-9a-f-]{27})\.wav$/.exec(f)?.[1]
      if (!id || this.db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(id)) continue
      const { size, birthtimeMs, mtimeMs } = statSync(join(this.audioDir, f))
      const ms = (size - 44) / 32
      if (ms < 1000) continue
      const at = Math.round(Math.min(birthtimeMs || mtimeMs, mtimeMs))
      this.db
        .prepare('INSERT INTO sessions (id, title, started_at, duration_ms, src_lang, tgt_lang, incomplete) VALUES (?, ?, ?, ?, ?, ?, 1)')
        .run(id, title(new Date(at)), at, Math.round(ms), srcLang, tgtLang)
      found++
    }
    return found
  }

  close(): void {
    this.closed = true
    this.db.close()
  }

  audioPath(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad session id')
    return join(this.audioDir, `${this.redoOf(id) ?? id}.wav`)
  }

  createSession(title: string, srcLang: string, tgtLang: string, keepAudio = true, importPath: string | null = null): string {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO sessions (id, title, started_at, src_lang, tgt_lang, incomplete, keep_audio, import_path) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, title, Date.now(), srcLang, tgtLang, keepAudio ? 1 : 0, importPath)
    return id
  }

  /** Media file that has to be read before this session can be transcribed. */
  importPath(id: string): string | null {
    const r = this.db.prepare('SELECT import_path AS p FROM sessions WHERE id = ?').get(id) as Row | undefined
    return (r?.p as string | null) ?? null
  }

  setImported(id: string, durationMs: number): void {
    this.db.prepare('UPDATE sessions SET import_path = NULL, duration_ms = ? WHERE id = ?').run(Math.round(durationMs), id)
  }

  /** Position from which a new engine resumes, and the captions that are still incomplete. */
  resumePoint(id: string): { startMs: number; nextId: number; unfinished: Segment[] } {
    const last = this.db.prepare('SELECT MAX(t1) AS t1, MAX(id) AS id FROM segments WHERE session_id = ?').get(id) as Row
    const at = this.db.prepare('SELECT processed_ms AS ms FROM sessions WHERE id = ?').get(id) as Row
    const startMs = Math.max((last.t1 as number) ?? 0, (at?.ms as number) ?? 0)
    const unfinished = this.segments(id).filter((s) => !s.done || (s.spk === undefined && s.t1 > startMs - 60_000))
    return { startMs, nextId: ((last.id as number) ?? 0) + 1, unfinished }
  }

  setProgress(id: string, processedMs: number, durationMs: number): void {
    this.db
      .prepare('UPDATE sessions SET processed_ms = MAX(processed_ms, ?), duration_ms = MAX(duration_ms, ?) WHERE id = ?')
      .run(Math.round(processedMs), Math.round(durationMs), id)
  }

  setComplete(id: string): void {
    this.db.prepare('UPDATE sessions SET incomplete = 0, processed_ms = duration_ms WHERE id = ?').run(id)
    const s = this.db.prepare('SELECT keep_audio FROM sessions WHERE id = ?').get(id) as Row | undefined
    if (s?.keep_audio === 0) {
      // The user chose not to keep audio: remove the working copy and the voice samples.
      this.dropAudio(id)
      this.db.prepare('UPDATE speakers SET sample = NULL WHERE session_id = ?').run(id)
      this.forget()
    }
  }

  /** If another program holds the file, removal is retried on the next start. */
  private dropAudio(id: string): void {
    try {
      rmSync(this.audioPath(id), { force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // see recover()
    }
  }

  /** Audio lost during recording. `atMs` is the position in the recording. */
  addGap(id: string, atMs: number, lostMs: number): void {
    this.db.prepare('INSERT INTO gaps (session_id, at_ms, lost_ms) VALUES (?, ?, ?)').run(id, Math.round(atMs), Math.round(lostMs))
  }

  gaps(id: string): Gap[] {
    return (this.db.prepare('SELECT at_ms, lost_ms FROM gaps WHERE session_id = ? ORDER BY at_ms').all(id) as Row[]).map((r) => ({ atMs: r.at_ms as number, lostMs: r.lost_ms as number }))
  }

  /** Saves a caption from the engine. Text corrected by the user in the meantime is preserved. */
  saveSegment(sessionId: string, s: Segment): void {
    this.db
      .prepare(
        `INSERT INTO segments (session_id, id, t0, t1, src, tgt, done, spk, mixed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id, id) DO UPDATE SET t0 = excluded.t0, t1 = excluded.t1,
           src = CASE WHEN edited & ${EDITED_SRC} THEN src ELSE excluded.src END,
           tgt = CASE WHEN edited & ${EDITED_TGT} THEN tgt ELSE excluded.tgt END,
           spk = CASE WHEN edited & ${EDITED_SPK} THEN spk ELSE excluded.spk END,
           done = excluded.done, mixed = excluded.mixed`
      )
      .run(sessionId, s.id, s.t0, s.t1, s.src, s.tgt, s.done ? 1 : 0, s.spk ?? null, s.mixed ? 1 : 0)
  }

  /**
   * Saves a user edit. Returns the updated caption, or null if nothing was saved because the caption no longer exists or
   * differs from the displayed one (`seen`), which happens when a second transcription has replaced it in the meantime.
   */
  editSegment(sessionId: string, id: number, change: Partial<Pick<Segment, 'src' | 'tgt' | 'spk'>>, seen?: Pick<Segment, 't0'>): Segment | null {
    const s = this.segment(sessionId, id)
    if (!s || (seen && seen.t0 !== s.t0)) return null
    const { src = s.src, tgt = s.tgt, spk = s.spk } = change
    if (spk !== undefined && spk !== s.spk && !this.speakers(sessionId).some((x) => x.id === spk)) return s
    const edited = (s.edited ?? 0) | (src !== s.src ? EDITED_SRC : 0) | (tgt !== s.tgt ? EDITED_TGT : 0) | (spk !== s.spk ? EDITED_SPK : 0)
    this.db
      .prepare('UPDATE segments SET src = ?, tgt = ?, spk = ?, mixed = ?, edited = ? WHERE session_id = ? AND id = ?')
      .run(src, tgt, spk ?? null, s.mixed && spk === s.spk ? 1 : 0, edited, sessionId, id)
    return this.segment(sessionId, id)
  }

  // ---- second transcription -------------------------------------------------

  redoOf(id: string): string | null {
    const r = this.db.prepare('SELECT redo_of AS o FROM sessions WHERE id = ?').get(id) as Row | undefined
    return (r?.o as string | null) ?? null
  }

  /** Second transcription of this session in progress, if any. */
  redo(id: string): string | null {
    const r = this.db.prepare('SELECT id FROM sessions WHERE redo_of = ?').get(id) as Row | undefined
    return (r?.id as string) ?? null
  }

  /** Starts a second transcription. The first transcript remains unchanged until the new one is complete. */
  createRedo(id: string): string | null {
    const s = this.session(id)
    if (!s || s.incomplete || !s.hasAudio || this.redoOf(id)) return null
    const begun = this.redo(id)
    if (begun) return begun
    const made = this.createSession(s.title, s.srcLang, s.tgtLang)
    this.db.prepare('UPDATE sessions SET redo_of = ?, duration_ms = ? WHERE id = ?').run(id, s.durationMs, made)
    return made
  }

  /**
   * Replaces the first transcript with the finished second one, except for user edits. The first one is kept for
   * `swapPrevious`.
   */
  applyRedo(redoId: string): Merged | null {
    const id = this.redoOf(redoId)
    const fresh = this.segments(redoId)
    if (!id) return null
    const drop = (): void => void this.db.prepare('DELETE FROM sessions WHERE id = ?').run(redoId)
    if (!fresh.length) {
      drop()
      return null
    }
    const fixed = (this.db.prepare('SELECT id FROM speakers WHERE session_id = ? AND (fixed = 1 OR name <> \'\' OR role IS NOT NULL)').all(id) as Row[]).map((r) => r.id as number)
    const merged = mergeTranscripts(this.segments(id), fresh, new Set(fixed))
    this.atomically(() => {
      this.keepOriginal(id)
      this.keepPrevious(id)
      const known = new Set((this.db.prepare('SELECT id FROM speakers WHERE session_id = ?').all(id) as Row[]).map((r) => r.id as number))
      for (const [n, now] of merged.speakers) {
        if (known.has(now)) continue
        known.add(now)
        this.db
          .prepare('INSERT INTO speakers (session_id, id, name, role, person_id, sample) SELECT ?, ?, name, role, person_id, sample FROM speakers WHERE session_id = ? AND id = ?')
          .run(id, now, redoId, n)
      }
      this.replaceSegments(id, merged.segments)
      this.db.prepare('UPDATE sessions SET old_edits = 0 WHERE id = ?').run(id)
      drop()
    })
    return merged
  }

  private atomically(f: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      f()
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private snapshot(id: string): [string, number, string, string] {
    const seen = this.db.prepare('SELECT id, seen FROM speakers WHERE session_id = ?').all(id)
    return [id, Date.now(), JSON.stringify(this.segments(id)), JSON.stringify(seen)]
  }

  private keepPrevious(id: string): void {
    this.db.prepare('INSERT OR REPLACE INTO previous (session_id, made_at, segments, speakers) VALUES (?, ?, ?, ?)').run(...this.snapshot(id))
  }

  /** `previous` stores a single version. A transcript that may contain unmarked user edits is archived permanently, once. */
  private keepOriginal(id: string): void {
    const s = this.db.prepare('SELECT old_edits AS o FROM sessions WHERE id = ?').get(id) as Row
    if (s.o) this.db.prepare('INSERT OR IGNORE INTO originals (session_id, made_at, segments, speakers) VALUES (?, ?, ?, ?)').run(...this.snapshot(id))
  }

  /** Also updates the list of speakers: those with a caption and those named by the user. */
  private replaceSegments(id: string, all: Segment[]): void {
    this.db.prepare('DELETE FROM segments WHERE session_id = ?').run(id)
    for (const s of all) {
      this.saveSegment(id, s)
      if (s.edited) this.db.prepare('UPDATE segments SET edited = ? WHERE session_id = ? AND id = ?').run(s.edited, id, s.id)
    }
    this.db
      .prepare(`UPDATE speakers SET seen = 0 WHERE session_id = ? AND name = '' AND fixed = 0 AND id NOT IN (SELECT spk FROM segments WHERE session_id = ? AND spk IS NOT NULL)`)
      .run(id, id)
    for (const n of new Set(all.map((s) => s.spk))) if (n) this.show(id, n)
  }

  /** Assigns the next free position in the list, unless the speaker already has one. */
  private show(id: string, n: number): void {
    this.db.prepare('INSERT INTO speakers (session_id, id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, n)
    this.db
      .prepare('UPDATE speakers SET seen = (SELECT MAX(seen) + 1 FROM speakers WHERE session_id = ?) WHERE session_id = ? AND id = ? AND seen = 0')
      .run(id, id, n)
  }

  /** Exchanges the current transcript with the previous one. The operation is its own inverse. */
  swapPrevious(id: string): void {
    this.putBack(id, 'previous')
  }

  /** Restores the transcript from before edits were tracked. The current one becomes the previous one. */
  restoreOriginal(id: string): void {
    this.putBack(id, 'originals')
  }

  private putBack(id: string, from: 'previous' | 'originals'): void {
    const r = this.db.prepare(`SELECT segments, speakers FROM ${from} WHERE session_id = ?`).get(id) as { segments: string; speakers: string } | undefined
    if (!r) return
    this.atomically(() => {
      this.keepPrevious(id)
      // Its edits are unknown, so the next pass has to ask for confirmation again.
      if (from === 'originals') this.db.prepare('UPDATE sessions SET old_edits = 1 WHERE id = ?').run(id)
      for (const s of JSON.parse(r.speakers) as { id: number; seen: number }[]) this.db.prepare('UPDATE speakers SET seen = ? WHERE session_id = ? AND id = ?').run(s.seen, id, s.id)
      this.replaceSegments(id, JSON.parse(r.segments) as Segment[])
    })
  }

  // ---- speakers -----------------------------------------------------------

  speakers(sessionId: string): Speaker[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, role, person_id, seen, sample IS NOT NULL AS has FROM speakers WHERE session_id = ? AND seen > 0 ORDER BY seen`
      )
      .all(sessionId) as Row[]
    return rows.map((r) => ({
      id: r.id as number,
      no: r.seen as number,
      name: r.name as string,
      role: r.role as Role | null,
      personId: r.person_id as string | null,
      hasSample: r.has === 1
    }))
  }

  /** Called when a speaker receives the first caption. Returns true if the speaker is new. */
  ensureSpeaker(sessionId: string, id: number, personId: string | null): boolean {
    const row = this.db.prepare('SELECT seen FROM speakers WHERE session_id = ? AND id = ?').get(sessionId, id) as Row | undefined
    if (row?.seen) return false
    const p = personId ? (this.db.prepare('SELECT name, role FROM people WHERE id = ?').get(personId) as Row | undefined) : undefined
    this.db
      .prepare(
        `INSERT INTO speakers (session_id, id, name, role, person_id, seen) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seen), 0) + 1 FROM speakers WHERE session_id = ?))
         ON CONFLICT (session_id, id) DO UPDATE SET seen = excluded.seen, name = excluded.name, role = excluded.role, person_id = excluded.person_id`
      )
      .run(sessionId, id, p?.name ?? '', p?.role ?? null, p ? personId : null, sessionId)
    return true
  }

  saveSpeaker(sessionId: string, s: Pick<Speaker, 'id' | 'name' | 'role'>): void {
    this.db
      .prepare('UPDATE speakers SET name = ?, role = ? WHERE session_id = ? AND id = ?')
      .run(s.name.trim().slice(0, 60), s.role, sessionId, s.id)
  }

  /** `byUser`: a later pass must not split the merged speakers again. */
  mergeSpeakers(sessionId: string, from: number, into: number, byUser = false): void {
    // The target must exist; otherwise the captions would refer to a missing speaker.
    if (from === into || !this.db.prepare('SELECT 1 FROM speakers WHERE session_id = ? AND id = ?').get(sessionId, into)) return
    this.atomically(() => {
      if (byUser) this.db.prepare('UPDATE speakers SET fixed = 1 WHERE session_id = ? AND id = ?').run(sessionId, into)
      this.db.prepare('UPDATE segments SET spk = ? WHERE session_id = ? AND spk = ?').run(into, sessionId, from)
      this.db.prepare('DELETE FROM speakers WHERE session_id = ? AND id = ?').run(sessionId, from)
    })
  }

  saveSample(sessionId: string, id: number, pcm: Int16Array): void {
    this.db
      .prepare(
        `INSERT INTO speakers (session_id, id, sample) VALUES (?, ?, ?)
         ON CONFLICT (session_id, id) DO UPDATE SET sample = excluded.sample`
      )
      .run(sessionId, id, toBlob(pcm))
  }

  samples(sessionId: string): { id: number; pcm: Int16Array }[] {
    const rows = this.db
      .prepare('SELECT id, sample FROM speakers WHERE session_id = ? AND sample IS NOT NULL ORDER BY id')
      .all(sessionId) as unknown as { id: number; sample: Uint8Array }[]
    return rows.map((r) => ({ id: r.id, pcm: toPcm(r.sample) }))
  }

  // ---- enrolled voices ----------------------------------------------------

  people(): Person[] {
    const rows = this.db.prepare('SELECT id, name, role, enabled, created_at FROM people ORDER BY created_at DESC').all() as Row[]
    return rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      role: r.role as Role | null,
      enabled: r.enabled === 1,
      createdAt: r.created_at as number
    }))
  }

  personSample(id: string): Int16Array | null {
    const r = this.db.prepare('SELECT sample FROM people WHERE id = ?').get(id) as { sample: Uint8Array } | undefined
    return r ? toPcm(r.sample) : null
  }

  /** Stores a voice for later sessions. Called only at the explicit request of the user. */
  enrol(sessionId: string, speakerId: number): Person | null {
    const s = this.db.prepare('SELECT name, role, sample, person_id FROM speakers WHERE session_id = ? AND id = ?').get(sessionId, speakerId) as
      | { name: string; role: string | null; sample: Uint8Array | null; person_id: string | null }
      | undefined
    if (!s?.sample || !s.name) return null
    const id = s.person_id ?? randomUUID()
    this.db
      .prepare(
        `INSERT INTO people (id, name, role, created_at, sample) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, role = excluded.role, sample = excluded.sample`
      )
      .run(id, s.name, s.role, Date.now(), s.sample)
    this.db.prepare('UPDATE speakers SET person_id = ? WHERE session_id = ? AND id = ?').run(id, sessionId, speakerId)
    return this.people().find((p) => p.id === id) ?? null
  }

  savePerson(p: Pick<Person, 'id' | 'name' | 'role' | 'enabled'>): void {
    this.db
      .prepare('UPDATE people SET name = ?, role = ?, enabled = ? WHERE id = ?')
      .run(p.name.trim().slice(0, 60) || '?', p.role, p.enabled ? 1 : 0, p.id)
  }

  /** Deletes all stored samples of this voice permanently; names in existing transcripts remain. */
  deletePerson(id: string): void {
    this.atomically(() => {
      this.db.prepare('UPDATE speakers SET person_id = NULL, sample = NULL WHERE person_id = ?').run(id)
      this.db.prepare('DELETE FROM people WHERE id = ?').run(id)
    })
    this.forget()
  }

  /**
   * Removes deleted content physically. Pages overwritten by secure_delete reach the database file only with a
   * checkpoint, so the write-ahead log is truncated. Backups are deleted as well; a new one is created shortly
   * afterwards.
   */
  private forget(): void {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    for (const f of [copyOf(this.path), beforeUpdate(this.path)]) rmSync(f, { force: true, maxRetries: 5, retryDelay: 50 })
  }

  /** Duration of the recording on disk. */
  recordedMs(id: string): number {
    const p = this.audioPath(id)
    return existsSync(p) ? Math.max(0, (statSync(p).size - 44) / 32) : 0
  }

  setDuration(id: string, ms: number): void {
    this.db.prepare('UPDATE sessions SET duration_ms = MAX(duration_ms, ?) WHERE id = ?').run(Math.round(ms), id)
  }

  rename(id: string, title: string): void {
    this.db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id)
  }

  deleteSession(id: string): void {
    // The recording belongs to the first transcript and is deleted before the database entry. If another program
    // holds the file, the session remains and can be deleted later, which avoids an orphaned file. A process that has
    // just been stopped may hold it briefly.
    if (this.redoOf(id) === null) rmSync(this.audioPath(id), { force: true, recursive: true, maxRetries: 10, retryDelay: 50 })
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
    this.forget()
  }

  /** Sessions whose title or captions contain every word of the query. */
  sessions(query = ''): SessionInfo[] {
    const words = query.trim().split(/\s+/).filter(Boolean)
    const like = words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`)
    const where = like
      .map(
        () => `(s.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM segments g WHERE g.session_id = s.id
               AND (g.src LIKE ? ESCAPE '\\' OR g.tgt LIKE ? ESCAPE '\\')))`
      )
      .join(' AND ')
    const rows = this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM segments g WHERE g.session_id = s.id) AS n
         FROM sessions s WHERE s.redo_of IS NULL ${where ? 'AND ' + where : ''} ORDER BY s.started_at DESC`
      )
      .all(...like.flatMap((l) => [l, l, l])) as Row[]
    return rows.map((r) => this.info(r))
  }

  session(id: string): SessionInfo | null {
    const r = this.db
      .prepare('SELECT s.*, (SELECT COUNT(*) FROM segments g WHERE g.session_id = s.id) AS n FROM sessions s WHERE id = ?')
      .get(id) as Row | undefined
    return r ? this.info(r) : null
  }

  private info(r: Row): SessionInfo {
    return {
      id: r.id as string,
      title: r.title as string,
      startedAt: r.started_at as number,
      durationMs: r.duration_ms as number,
      srcLang: r.src_lang as string,
      tgtLang: r.tgt_lang as string,
      hasAudio: existsSync(this.audioPath(r.id as string)),
      segmentCount: r.n as number,
      processedMs: r.processed_ms as number,
      incomplete: r.incomplete === 1,
      redoMs: this.redoProgress(r.id as string),
      hasPrevious: this.db.prepare('SELECT 1 FROM previous WHERE session_id = ?').get(r.id as string) !== undefined,
      hasOriginal: r.old_edits !== 1 && this.db.prepare('SELECT 1 FROM originals WHERE session_id = ?').get(r.id as string) !== undefined,
      oldEdits: r.old_edits === 1
    }
  }

  private redoProgress(id: string): number | null {
    const r = this.db.prepare('SELECT processed_ms AS ms FROM sessions WHERE redo_of = ?').get(id) as Row | undefined
    return r ? (r.ms as number) : null
  }

  segments(id: string): Segment[] {
    return (this.db.prepare(`SELECT ${CAPTION} FROM segments WHERE session_id = ? ORDER BY id`).all(id) as Row[]).map(toSegment)
  }

  private segment(sessionId: string, id: number): Segment | null {
    const r = this.db.prepare(`SELECT ${CAPTION} FROM segments WHERE session_id = ? AND id = ?`).get(sessionId, id) as Row | undefined
    return r ? toSegment(r) : null
  }

  glossaries(): Glossary[] {
    const state = new Map(
      (this.db.prepare('SELECT id, enabled FROM builtin_state').all() as Row[]).map((r) => [r.id, r.enabled === 1])
    )
    const own = (this.db.prepare(`SELECT * FROM glossaries WHERE id NOT LIKE '${PACK}%' ORDER BY name`).all() as Row[]).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      enabled: r.enabled === 1,
      builtin: false,
      terms: readTerms(r.terms as string)
    }))
    return [...own, ...BUILTIN_GLOSSARIES.map((g) => ({ ...g, enabled: state.get(g.id) ?? false, builtin: true }))]
  }

  saveGlossary(g: Glossary): void {
    if (g.builtin) {
      this.db
        .prepare('INSERT INTO builtin_state VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled')
        .run(g.id, g.enabled ? 1 : 0)
      return
    }
    const seen = new Map<string, GlossaryTerm>()
    for (const t of g.terms) {
      const src = t.src.trim().slice(0, TERM_MAX)
      const tgt = t.tgt.trim().slice(0, TERM_MAX)
      const same = seen.get(src.toLowerCase())
      // Duplicate terms: the first entry is kept unless only the later one has a translation.
      if (same) same.tgt ||= tgt
      else if (src && seen.size < TERMS_MAX) seen.set(src.toLowerCase(), { src, tgt })
    }
    const terms = [...seen.values()]
    this.db
      .prepare(
        `INSERT INTO glossaries VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, enabled = excluded.enabled, terms = excluded.terms`
      )
      .run(g.id || randomUUID(), g.name.trim() || 'Glossary', g.enabled ? 1 : 0, JSON.stringify(terms))
  }

  deleteGlossary(id: string): void {
    this.db.prepare('DELETE FROM glossaries WHERE id = ?').run(id)
  }

  packs(): { id: string; enabled: boolean; terms: number }[] {
    const rows = this.db.prepare(`SELECT id, enabled, json_array_length(terms) AS n FROM glossaries WHERE id LIKE '${PACK}%'`).all() as Row[]
    return rows.map((r) => ({ id: (r.id as string).slice(PACK.length), enabled: r.enabled === 1, terms: r.n as number }))
  }

  savePack(id: string, name: string, terms: GlossaryTerm[]): void {
    this.db
      .prepare(
        `INSERT INTO glossaries VALUES (?, ?, 1, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, enabled = 1, terms = excluded.terms`
      )
      .run(PACK + id, name, JSON.stringify(terms))
  }

  enablePack(id: string, enabled: boolean): void {
    this.db.prepare('UPDATE glossaries SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, PACK + id)
  }

  removePack(id: string): void {
    this.deleteGlossary(PACK + id)
  }

  /**
   * Terms for a lecture in the given language. User-defined terms take precedence and come first, so that they are kept
   * when the vocabulary is truncated. Downloaded lists come last and are used for translation only.
   */
  activeTerms(srcLang: string): GlossaryTerm[] {
    const packs = this.db.prepare(`SELECT terms FROM glossaries WHERE enabled = 1 AND id LIKE '${PACK}%' ORDER BY id`).all() as Row[]
    const all = [
      ...this.glossaries().filter((g) => g.enabled).flatMap((g) => g.terms),
      ...packs.flatMap((r) => readTerms(r.terms as string).map((t) => ({ ...t, quiet: true as const })))
    ]
    const seen = new Set<string>()
    return all
      .map((t) => directed(t, srcLang))
      .filter((t) => !seen.has(t.src.toLowerCase()) && seen.add(t.src.toLowerCase()))
  }
}
