import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanSettings } from '../src/main/clean'
import { moveData } from '../src/main/move'
import { copyFor, folderState, renew, troubleOf } from '../src/main/open'
import { beforeUpdate, copyOf, NewerDatabase, SCHEMA, Store } from '../src/main/store'
import { clean, textOf } from '../src/shared/clean-log'
import type { Segment, Settings } from '../src/shared/types'
import { compareVersions, newestVersion } from '../src/shared/version'

const root = mkdtempSync(join(tmpdir(), 'lecturiend-safe-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let dir = ''
let db = ''
let n = 0
beforeEach(() => {
  dir = join(root, String(++n))
  mkdirSync(dir)
  db = join(dir, 'lecturiend.db')
})

const caption = (id: number, src: string, tgt = '', t0 = id * 1000): Segment => ({ id, t0, t1: t0 + 900, src, tgt, done: true })
const wav = (id: string, seconds: number, at = dir): void => writeFileSync(join(at, `${id}.wav`), Buffer.alloc(44 + seconds * 32000, 1))
const title = (): string => 'Recovered'

describe('data folder at startup', () => {
  it('uses an existing folder', () => expect(folderState(dir)).toBe('present'))

  it('treats a deleted folder on an available drive as a new installation', () => {
    expect(folderState(join(dir, 'LecturiendData'))).toBe('absent')
    expect(folderState(join(dir, 'deleted', 'too', 'LecturiendData'))).toBe('absent')
  })

  it('distinguishes a disconnected drive, which may still contain recordings', () => {
    const free = [...'ZYXWVUTSRQPONMLKJIHGFE'].find((c) => !existsSync(c + ':\\'))
    expect(folderState(`${free}:\\LecturiendData`)).toBe('offline')
  })
})

/** Database with the schema of the first versions and an unmarked user edit. */
function oldDatabase(): string {
  const s = new Store(db, dir)
  const id = s.createSession('Old lecture', 'en', 'zh')
  s.saveSegment(id, caption(1, 'corrected by hand', '手改的译文'))
  s.setComplete(id)
  s.close()
  const raw = new DatabaseSync(db)
  raw.exec('DROP TABLE originals; DROP TABLE gaps; ALTER TABLE segments DROP COLUMN edited; ALTER TABLE sessions DROP COLUMN old_edits; PRAGMA user_version = 0')
  raw.close()
  return id
}

describe('database opening', () => {
  it('creates a copy before a schema migration', () => {
    const id = oldDatabase()
    const s = new Store(db, dir)
    expect(s.segments(id)[0].src).toBe('corrected by hand')
    s.close()
    const copy = new DatabaseSync(beforeUpdate(db), { readOnly: true })
    expect(copy.prepare('PRAGMA user_version').get()).toEqual({ user_version: 0 })
    expect(copy.prepare('SELECT COUNT(*) AS n FROM segments').get()).toEqual({ n: 1 })
    copy.close()
  })
  it('rolls back a failed schema migration completely', () => {
    oldDatabase()
    // A view that occupies the name of a new table makes the last migration step fail.
    const raw = new DatabaseSync(db)
    raw.exec('CREATE VIEW gaps AS SELECT 1 AS session_id')
    raw.close()
    expect(() => new Store(db, dir)).toThrow()
    const after = new DatabaseSync(db)
    expect(after.prepare('PRAGMA user_version').get()).toEqual({ user_version: 0 })
    expect((after.prepare('PRAGMA table_info(segments)').all() as { name: string }[]).some((c) => c.name === 'edited')).toBe(false)
    expect(after.prepare('SELECT src FROM segments').get()).toEqual({ src: 'corrected by hand' })
    after.close()
  })
  it('rejects a database of a later version without modifying it', () => {
    new Store(db, dir).close()
    const raw = new DatabaseSync(db)
    raw.exec(`PRAGMA user_version = ${SCHEMA + 1}`)
    raw.close()
    const before = readFileSync(db)
    let error: unknown
    try {
      new Store(db, dir)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(NewerDatabase)
    expect(troubleOf(error)).toBe('newer')
    expect(readFileSync(db).equals(before)).toBe(true)
  })
  it('restores the backup, keeps the damaged file and recovers later recordings', async () => {
    const s = new Store(db, dir)
    const first = s.createSession('First', 'en', 'zh')
    s.saveSegment(first, caption(1, 'saved'))
    wav(first, 3)
    s.setComplete(first)
    await s.backup()
    const later = s.createSession('Later', 'en', 'zh')
    wav(later, 5)
    s.close()
    writeFileSync(db, Buffer.alloc(8192, 0x5a))
    let error: unknown
    try {
      new Store(db, dir)
    } catch (e) {
      error = e
    }
    expect(troubleOf(error)).toBe('damaged')
    expect(copyFor(db)?.path).toBe(copyOf(db))
    const r = renew(db, dir, true, title, 'en', 'zh')
    expect(readFileSync(r.aside)[0]).toBe(0x5a)
    expect(r.found).toBe(1)
    expect(r.store.segments(first)[0].src).toBe('saved')
    expect(r.store.session(later)).toMatchObject({ title: 'Recovered', incomplete: true, durationMs: 5000 })
    r.store.close()
  })
  it('restores the original state if the backup is damaged as well', () => {
    writeFileSync(db, Buffer.alloc(8192, 0x5a))
    writeFileSync(copyOf(db), Buffer.alloc(8192, 0x5b))
    expect(() => renew(db, dir, true, title, 'en', 'zh')).toThrow()
    expect([readFileSync(db)[0], readFileSync(copyOf(db))[0]]).toEqual([0x5a, 0x5b])
    expect(readdirSync(dir).filter((f) => f.includes('damaged'))).toEqual([])
    // Creating a new database is still possible.
    const r = renew(db, dir, false, title, 'en', 'zh')
    expect(r.store.sessions()).toEqual([])
    r.store.close()
  })
  it('does not overwrite an intact backup with a damaged database', async () => {
    const s = new Store(db, dir)
    for (let i = 0; i < 400; i++) s.saveSegment(i ? s.sessions()[0].id : s.createSession('A', 'en', 'zh'), caption(i + 1, 'words '.repeat(40)))
    await s.backup()
    s.close()
    const good = readFileSync(copyOf(db))
    const bytes = readFileSync(db)
    bytes.fill(0x5a, 40_000, 60_000)
    writeFileSync(db, bytes)
    utimesSync(copyOf(db), 0, 0)
    let opened: Store | null = null
    try {
      opened = new Store(db, dir)
      expect(opened.backupOlderThan(1000)).toBe(true)
      await expect(opened.backup()).rejects.toThrow(/damaged|malformed/)
    } catch (e) {
      expect(troubleOf(e)).toBe('damaged')
    }
    opened?.close()
    expect(readFileSync(copyOf(db)).equals(good)).toBe(true)
  })
})

describe('user edits', () => {
  it('survive a second transcription of a session without edit tracking', () => {
    const id = oldDatabase()
    wav(id, 5)
    const s = new Store(db, dir)
    for (const text of ['second pass', 'third pass']) {
      const redo = s.createRedo(id)!
      s.saveSegment(redo, caption(1, text))
      s.applyRedo(redo)
    }
    expect(s.segments(id)[0].src).toBe('third pass')
    // "Previous" now contains the second pass. The first transcript is still archived.
    expect(s.session(id)).toMatchObject({ hasPrevious: true, hasOriginal: true })
    s.restoreOriginal(id)
    expect(s.segments(id)[0]).toMatchObject({ src: 'corrected by hand', tgt: '手改的译文' })
    expect(s.session(id)).toMatchObject({ oldEdits: true, hasOriginal: false })
    s.swapPrevious(id)
    expect(s.segments(id)[0].src).toBe('third pass')
    s.close()
  })
  it('are not applied to a caption that replaced the displayed one', () => {
    const s = new Store(db, dir)
    const id = s.createSession('A', 'en', 'zh')
    s.saveSegment(id, caption(1, 'new words', '', 7000))
    expect(s.editSegment(id, 1, { src: 'x' }, { t0: 1000 })).toBeNull()
    expect(s.segments(id)[0].src).toBe('new words')
    expect(s.editSegment(id, 1, { src: 'x' }, { t0: 7000 })?.src).toBe('x')
    s.close()
  })
  it('are preserved when the target of a speaker merge no longer exists', () => {
    const s = new Store(db, dir)
    const id = s.createSession('A', 'en', 'zh')
    s.saveSegment(id, { ...caption(1, 'a'), spk: 1 })
    s.ensureSpeaker(id, 1, null)
    s.saveSpeaker(id, { id: 1, name: 'Ada', role: null })
    s.mergeSpeakers(id, 1, 9, true)
    expect(s.speakers(id).map((x) => x.name)).toEqual(['Ada'])
    expect(s.segments(id)[0].spk).toBe(1)
    s.close()
  })
  it('are deduplicated per glossary term', () => {
    const s = new Store(db, dir)
    s.saveGlossary({ id: '', name: 'G', enabled: true, builtin: false, terms: [{ src: ' SVD ', tgt: '' }, { src: 'svd', tgt: '奇异值分解' }, { src: '', tgt: 'x' }, { src: 'y'.repeat(900), tgt: '' }] })
    const g = s.glossaries().find((x) => !x.builtin)!
    expect(g.terms.map((t) => [t.src.length, t.tgt])).toEqual([[3, '奇异值分解'], [200, '']])
    s.close()
  })
})

describe('deleted data', () => {
  it('is removed from all backups', async () => {
    const s = new Store(db, dir)
    const id = s.createSession('Secret title', 'en', 'zh')
    wav(id, 1)
    await s.backup()
    expect(readFileSync(copyOf(db)).includes('Secret title')).toBe(true)
    s.deleteSession(id)
    expect(existsSync(copyOf(db))).toBe(false)
    expect(existsSync(join(dir, `${id}.wav`))).toBe(false)
    s.close()
    expect(readdirSync(dir).some((f) => readFileSync(join(dir, f)).includes('Secret title'))).toBe(false)
  })
})

describe('recording gaps', () => {
  it('are stored with the session', () => {
    const s = new Store(db, dir)
    const id = s.createSession('A', 'en', 'zh')
    s.addGap(id, 9000.4, 41_000)
    s.addGap(id, 2000, 1500)
    expect(s.gaps(id)).toEqual([{ atMs: 2000, lostMs: 1500 }, { atMs: 9000, lostMs: 41_000 }])
    s.deleteSession(id)
    expect(s.gaps(id)).toEqual([])
    s.close()
  })
})

describe('moving the data folder', () => {
  const fill = (): string => {
    const from = join(dir, 'from')
    for (const d of ['recordings', 'models']) mkdirSync(join(from, d), { recursive: true })
    writeFileSync(join(from, 'lecturiend.db'), 'db')
    writeFileSync(join(from, 'recordings', 'a.wav'), 'sound')
    writeFileSync(join(from, 'models', 'm.gguf'), 'model')
    return from
  }
  it('moves all files and reverts the move', async () => {
    const from = fill()
    const to = join(dir, '新的 folder')
    const move = await moveData(from, to)
    expect(readFileSync(join(to, 'recordings', 'a.wav'), 'utf8')).toBe('sound')
    expect(existsSync(join(from, 'lecturiend.db'))).toBe(false)
    await move.undo()
    expect(readFileSync(join(from, 'lecturiend.db'), 'utf8')).toBe('db')
    expect(readFileSync(join(from, 'models', 'm.gguf'), 'utf8')).toBe('model')
  })
  it('rejects nested folders and folders with other recordings', async () => {
    const from = fill()
    await expect(moveData(from, join(from, 'recordings', 'x'))).rejects.toThrow('target-inside')
    const to = join(dir, 'to')
    mkdirSync(join(to, 'recordings'), { recursive: true })
    writeFileSync(join(to, 'recordings', 'b.wav'), 'other')
    await expect(moveData(from, to)).rejects.toThrow('target-not-empty')
    expect(statSync(join(from, 'lecturiend.db')).size).toBe(2)
  })
})

describe('settings validation', () => {
  const base = cleanSettings(
    { srcLang: 'en', tgtLang: 'zh', uiLang: 'zh', theme: 'system', tier: 'auto', audioKind: 'mic', captionMode: 'both', fontSize: 20, dataDir: 'D:\\x', overlay: { mode: 'both', fontSize: 30, opacity: 0.5, lines: 2, clickThrough: false, textColor: '#ffffff', bounds: null } },
    { slowUntil: {}, overlay: {} } as unknown as Settings
  )
  it('keeps valid values only', () => {
    const s = cleanSettings({ fontSize: 9999, tier: 'ultra', srcLang: 'zh', overlay: { lines: 'many', textColor: 'red; background: url(x)', bounds: { x: 1, y: 2, width: -5, height: 3 } }, extra: 1 }, base)
    expect(s).toMatchObject({ fontSize: 44, tier: 'auto', srcLang: 'zh', dataDir: 'D:\\x', overlay: { lines: 2, textColor: '#ffffff', bounds: null } })
    expect('extra' in s).toBe(false)
    for (const x of [null, 7, 'x', []]) expect(cleanSettings(x, base)).toEqual(base)
  })
})

describe('versions and logging', () => {
  it('compares versions according to semver', () => {
    const order = ['0.1.0', '0.2.0-beta.2', '0.2.0-rc.1', '0.2.0-rc.2', '0.2.0-rc.10', '0.2.0', '0.10.0', '1.0.0']
    for (let i = 1; i < order.length; i++) {
      expect(compareVersions(order[i], order[i - 1])).toBe(1)
      expect(compareVersions(order[i - 1], `v${order[i]}`)).toBe(-1)
    }
    expect(compareVersions('0.2.0', '0.2.0')).toBe(0)
  })

  it('offers pre-releases only to users of a pre-release', () => {
    const list = [{ tag_name: 'v0.3.0-rc.1', prerelease: true }, { tag_name: 'v0.2.0', prerelease: false }, { tag_name: 'v0.9.0', prerelease: false, draft: true }, { tag_name: 'nightly', prerelease: false }]
    expect(newestVersion(list, '0.2.0-rc.1')).toBe('0.3.0-rc.1')
    expect(newestVersion(list, '0.1.0')).toBe('0.2.0')
    expect(newestVersion([list[0]], '0.1.0')).toBeNull()
  })
  it('removes the user name from log messages', () => {
    expect(clean('ENOENT C:\\Users\\Ada (x)\\AppData\\f and c:/users/ada (x)/g', 'C:\\Users\\Ada (x)')).toBe('ENOENT ~\\AppData\\f and ~/g')
  })
  it('removes file names from log messages', () => {
    let error: unknown
    try {
      readFileSync(join(dir, 'My lecture.docx'))
    } catch (e) {
      error = e
    }
    expect(textOf(error)).toContain('ENOENT')
    expect(textOf(error)).not.toContain('My lecture')
  })
})
