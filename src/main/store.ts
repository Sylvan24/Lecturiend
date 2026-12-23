import { randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BUILTIN_GLOSSARIES } from '../shared/glossaries'
import type { Glossary, GlossaryTerm, Segment, SessionInfo } from '../shared/types'

type Row = Record<string, string | number | null>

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
    `)
  }

  close(): void {
    this.db.close()
  }

  audioPath(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad session id')
    return join(this.audioDir, `${id}.wav`)
  }

  createSession(title: string, srcLang: string, tgtLang: string): string {
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO sessions (id, title, started_at, src_lang, tgt_lang) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, Date.now(), srcLang, tgtLang)
    return id
  }

  saveSegment(sessionId: string, s: Segment): void {
    this.db
      .prepare(
        `INSERT INTO segments (session_id, id, t0, t1, src, tgt) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id, id) DO UPDATE SET t0 = excluded.t0, t1 = excluded.t1, src = excluded.src, tgt = excluded.tgt`
      )
      .run(sessionId, s.id, s.t0, s.t1, s.src, s.tgt)
  }

  setDuration(id: string, ms: number): void {
    this.db.prepare('UPDATE sessions SET duration_ms = MAX(duration_ms, ?) WHERE id = ?').run(Math.round(ms), id)
  }

  rename(id: string, title: string): void {
    this.db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id)
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
    rmSync(this.audioPath(id), { force: true })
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
      segmentCount: r.n as number
    }
  }

  segments(id: string): Segment[] {
    const rows = this.db.prepare('SELECT id, t0, t1, src, tgt FROM segments WHERE session_id = ? ORDER BY id').all(id)
    return (rows as unknown as Omit<Segment, 'done'>[]).map((r) => ({ ...r, done: true }))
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
