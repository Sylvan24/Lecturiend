import { randomUUID } from 'node:crypto'
import { existsSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BUILTIN_GLOSSARIES } from '../shared/glossaries'
import type { Glossary, GlossaryTerm, Person, Role, Segment, SessionInfo, Speaker } from '../shared/types'

type Row = Record<string, string | number | null>

const toBlob = (pcm: Int16Array): Uint8Array => new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
const toPcm = (b: Uint8Array): Int16Array => new Int16Array(new Uint8Array(b).buffer)

/** Transcripts and glossaries in one SQLite file. Every caption is saved as soon as it exists. */
export class Store {
  private readonly db: DatabaseSync

  constructor(
    path: string,
    private readonly audioDir: string
  ) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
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
    // The media file whose sound still has to be copied; NULL once the working copy is complete.
    this.addColumn('sessions', 'import_path', 'TEXT')
    this.recover()
  }

  private addColumn(table: string, name: string, type: string): void {
    const has = (this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((c) => c.name === name)
    if (!has) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
  }

  /** After a crash of the whole app the length of a session is known only from its recording. */
  private recover(): void {
    for (const { id } of this.db.prepare('SELECT id FROM sessions WHERE incomplete = 1 AND import_path IS NULL').all() as { id: string }[]) {
      const path = this.audioPath(id)
      if (existsSync(path)) this.setDuration(id, (statSync(path).size - 44) / 32)
      else this.db.prepare('UPDATE sessions SET incomplete = 0 WHERE id = ?').run(id)
    }
  }

  close(): void {
    this.db.close()
  }

  audioPath(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad session id')
    return join(this.audioDir, `${id}.wav`)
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

  /** The media file that still has to be read before this session can be transcribed. */
  importPath(id: string): string | null {
    const r = this.db.prepare('SELECT import_path AS p FROM sessions WHERE id = ?').get(id) as Row | undefined
    return (r?.p as string | null) ?? null
  }

  setImported(id: string, durationMs: number): void {
    this.db.prepare('UPDATE sessions SET import_path = NULL, duration_ms = ? WHERE id = ?').run(Math.round(durationMs), id)
  }

  /** Where a new engine has to continue, and which captions are missing something. */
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
      // The user did not want audio kept: remove the working copy and the voice samples.
      rmSync(this.audioPath(id), { force: true })
      this.db.prepare('UPDATE speakers SET sample = NULL WHERE session_id = ?').run(id)
    }
  }

  saveSegment(sessionId: string, s: Segment): void {
    this.db
      .prepare(
        `INSERT INTO segments (session_id, id, t0, t1, src, tgt, done, spk, mixed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id, id) DO UPDATE SET t0 = excluded.t0, t1 = excluded.t1, src = excluded.src,
           tgt = excluded.tgt, done = excluded.done, spk = excluded.spk, mixed = excluded.mixed`
      )
      .run(sessionId, s.id, s.t0, s.t1, s.src, s.tgt, s.done ? 1 : 0, s.spk ?? null, s.mixed ? 1 : 0)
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

  /** Called when a speaker first gets a caption. Returns true if they are new. */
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

  mergeSpeakers(sessionId: string, from: number, into: number): void {
    if (from === into) return
    this.db.prepare('UPDATE segments SET spk = ? WHERE session_id = ? AND spk = ?').run(into, sessionId, from)
    this.db.prepare('DELETE FROM speakers WHERE session_id = ? AND id = ?').run(sessionId, from)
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

  // ---- enrolled people ----------------------------------------------------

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

  /** Keep a voice for later sessions. Only ever called on the user's request. */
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

  /** Every stored sample of this voice is gone for good; names in old transcripts stay. */
  deletePerson(id: string): void {
    this.db.prepare('UPDATE speakers SET person_id = NULL, sample = NULL WHERE person_id = ?').run(id)
    this.db.prepare('DELETE FROM people WHERE id = ?').run(id)
  }

  setDuration(id: string, ms: number): void {
    this.db.prepare('UPDATE sessions SET duration_ms = MAX(duration_ms, ?) WHERE id = ?').run(Math.round(ms), id)
  }

  rename(id: string, title: string): void {
    this.db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id)
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
    // A process that was just stopped may hold the file for another moment.
    rmSync(this.audioPath(id), { force: true, recursive: true, maxRetries: 10, retryDelay: 50 })
  }

  /** Sessions whose title or any caption contains every word of the query. */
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
         FROM sessions s ${where ? 'WHERE ' + where : ''} ORDER BY s.started_at DESC`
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
      incomplete: r.incomplete === 1
    }
  }

  segments(id: string): Segment[] {
    const rows = this.db
      .prepare('SELECT id, t0, t1, src, tgt, done, spk, mixed FROM segments WHERE session_id = ? ORDER BY id')
      .all(id) as Row[]
    return rows.map((r) => ({
      id: r.id as number,
      t0: r.t0 as number,
      t1: r.t1 as number,
      src: r.src as string,
      tgt: r.tgt as string,
      done: r.done === 1,
      spk: (r.spk as number | null) ?? undefined,
      mixed: r.mixed === 1
    }))
  }

  glossaries(): Glossary[] {
    const state = new Map(
      (this.db.prepare('SELECT id, enabled FROM builtin_state').all() as Row[]).map((r) => [r.id, r.enabled === 1])
    )
    const own = (this.db.prepare('SELECT * FROM glossaries ORDER BY name').all() as Row[]).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      enabled: r.enabled === 1,
      builtin: false,
      terms: JSON.parse(r.terms as string) as GlossaryTerm[]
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
    const terms = g.terms.map((t) => ({ src: t.src.trim(), tgt: t.tgt.trim() })).filter((t) => t.src)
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

  /** The user's own terms come first, so they win when the vocabulary is trimmed. */
  activeTerms(): GlossaryTerm[] {
    const seen = new Set<string>()
    return this.glossaries()
      .filter((g) => g.enabled)
      .flatMap((g) => g.terms)
      .filter((t) => !seen.has(t.src.toLowerCase()) && seen.add(t.src.toLowerCase()))
  }
}
