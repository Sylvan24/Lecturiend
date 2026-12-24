import { strFromU8, unzipSync, strToU8, zipSync } from 'fflate'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { AudioHistory, WavWriter } from '../src/engine/audio'
import { RecordingReader } from '../src/engine/recording'
import { clock, render } from '../src/main/exporters'
import { decodeText, extractTerms, parseGlossary, readMaterial } from '../src/main/materials'
import { Store } from '../src/main/store'
import { toCues, wrap } from '../src/main/subtitles'
import { MODELS, pickRefiner, pickWording, recommendTier, TIERS, tierModels } from '../src/shared/catalog'
import { BUILTIN_GLOSSARIES } from '../src/shared/glossaries'
import type { Segment, SessionInfo, Speaker } from '../src/shared/types'

const dir = mkdtempSync(join(tmpdir(), 'lecturiend-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const info: SessionInfo = { id: 'x', title: 'Algebra <1>', startedAt: 0, durationMs: 9000, srcLang: 'en', tgtLang: 'zh', hasAudio: false, segmentCount: 2, processedMs: 9000, incomplete: false, redoMs: null, hasPrevious: false, hasOriginal: false, oldEdits: false }
const segs: Segment[] = [
  { id: 1, t0: 0, t1: 1500, src: 'A & B', tgt: '甲和乙', done: true },
  { id: 2, t0: 3_661_001, t1: 3_661_001, src: '=SUM(A1)', tgt: '', done: true }
]

describe('export', () => {
  it('formats time', () => expect(clock(3_661_001, ',')).toBe('01:01:01,001'))
  it('writes SRT with both languages and a minimum duration', () => {
    const s = render('srt', info, segs, 'both') as string
    expect(s).toContain('1\r\n00:00:00,000 --> 00:00:01,500\r\nA & B\r\n甲和乙\r\n')
    expect(s).toContain('01:01:01,001 --> 01:01:02,001')
  })
  it('escapes VTT and disarms spreadsheet formulas', () => {
    expect(render('vtt', info, segs, 'source')).toContain('A &amp; B')
    expect(render('csv', info, segs, 'both')).toContain(`"'=SUM(A1)"`)
  })
  it('writes a valid Word file', () => {
    const x = strFromU8(unzipSync(render('docx', info, segs, 'both') as Uint8Array)['word/document.xml'])
    expect(x).toContain('Algebra &lt;1&gt;')
    expect(x).toContain('甲和乙')
  })
})

describe('subtitles', () => {
  const plain = (x: string): string => x.replace(/\s+/g, '')
  const src = 'Today we look at the eigenvalues of a symmetric matrix, and why they are always real, which is what makes the spectral theorem work. After that, there is a short example with numbers.'
  const tgt = '今天我们来看对称矩阵的特征值，以及它们为什么总是实数，这正是谱定理成立的原因。之后有一个带数字的简短例子，用到 NumPy 2.0 和 GPT-4。'
  const long: Segment = { id: 1, t0: 1000, t1: 13_000, src, tgt, done: true }
  it('fits the screen without losing a word', () => {
    const cues = toCues([long], (s) => [s.src, s.tgt])
    expect(cues.length).toBeGreaterThan(1)
    expect(plain(toCues([long], (s) => [s.src]).flatMap((c) => c.lines).join(''))).toBe(plain(src))
    expect(plain(toCues([long], (s) => [s.tgt]).flatMap((c) => c.lines).join(''))).toBe(plain(tgt))
    for (const l of cues.flatMap((c) => c.lines)) {
      expect([...l].reduce((n, c) => n + (c > '\u2e80' ? 2 : 1), 0)).toBeLessThanOrEqual(42)
      expect(l).not.toMatch(/^[，。,.]/)
    }
    expect(cues[0].t0).toBe(1000)
    expect(cues.at(-1)!.t1).toBeGreaterThanOrEqual(13_000)
    cues.slice(1).forEach((c, i) => expect(c.t0).toBeGreaterThanOrEqual(cues[i].t1))
  })
  it('leaves words whole and time to read', () => {
    expect(wrap('一个很长的句子里提到了 Transformer 模型以及它在机器翻译领域中的各种应用').join('|')).toMatch(/Transformer/)
    const quick = { ...long, t0: 0, t1: 400, src: 'That is a rather quick remark.' }
    expect(toCues([quick], (s) => [s.src])[0].t1).toBeGreaterThan(1500)
    expect(toCues([quick, { ...quick, id: 2, t0: 700, t1: 1100 }], (s) => [s.src])[0].t1).toBe(700)
  })
  it('copes with text that has no place to break', () => expect(wrap('x'.repeat(100))).toEqual(['x'.repeat(100)]))
})

describe('export with speakers', () => {
  const speakers: Speaker[] = [
    { id: 1, no: 1, name: '王老师', role: 'teacher', personId: null, hasSample: true },
    { id: 4, no: 2, name: '', role: null, personId: null, hasSample: false }
  ]
  const spoken = [{ ...segs[0], spk: 1 }, { ...segs[1], spk: 4 }, { ...segs[0], id: 3, spk: 0 }]
  it('names every voice and admits when it is unclear', () => {
    const txt = render('txt', info, spoken, 'source', speakers) as string
    expect(txt).toContain('王老师：A & B')
    expect(txt).toContain('说话人 2：=SUM(A1)')
    expect(txt).toContain('不确定：A & B')
    expect(render('vtt', info, spoken, 'source', speakers, 'en')).toContain('<v Speaker 2>')
    expect(render('csv', info, spoken, 'source', speakers)).toContain('"王老师"')
  })
  it('stays quiet about a single nameless voice', () => {
    expect(render('txt', info, spoken.slice(1, 2), 'source', speakers.slice(1))).not.toContain('说话人')
  })
})

describe('course material', () => {
  it('reads glossaries in common shapes', () => {
    expect(parseGlossary('source,target\neigenvalue,特征值\n"a, b",丙')).toEqual([{ src: 'eigenvalue', tgt: '特征值' }, { src: 'a, b', tgt: '丙' }])
    expect(parseGlossary('ring\t环\nfield = 域\nkernel')).toEqual([{ src: 'ring', tgt: '环' }, { src: 'field', tgt: '域' }, { src: 'kernel', tgt: '' }])
  })
  it('decodes GB18030 files', () => expect(decodeText(new Uint8Array([0xbb, 0xb7]))).toBe('环'))
  it('finds repeated technical terms, not everyday words', () => {
    const t = extractTerms(('We study the singular value decomposition. The SVD gives eigenvalues. ' + 'Consider the singular value decomposition and the SVD of a matrix with eigenvalues. ').repeat(3))
    expect(t).toContain('SVD')
    expect(t.join('|')).toMatch(/singular value decomposition/)
    expect(t).toContain('eigenvalue')
    expect(t).not.toContain('Consider')
  })
  it('reads PowerPoint text', async () => {
    const p = join(dir, 'a.pptx')
    writeFileSync(p, zipSync({ 'ppt/slides/slide1.xml': strToU8('<a:p><a:t>Navier &amp; Stokes</a:t></a:p><a:p><a:t>Next</a:t></a:p>') }))
    expect(await readMaterial(p)).toBe('Navier & Stokes\nNext\n')
  })
})

describe('store', () => {
  it('keeps, searches, edits and deletes transcripts', () => {
    const s = new Store(join(dir, 'a.db'), dir)
    const id = s.createSession('Lecture 1', 'en', 'zh')
    s.saveSegment(id, segs[0])
    s.saveSegment(id, { ...segs[0], tgt: '甲与乙 100%' })
    expect(s.segments(id)).toHaveLength(1)
    expect(s.sessions('甲与乙 lecture')).toHaveLength(1)
    expect(s.sessions('100%')).toHaveLength(1)
    expect(s.sessions('_')).toHaveLength(0)
    s.deleteSession(id)
    expect(s.segments(id)).toHaveLength(0)
    expect(() => s.audioPath('../../x')).toThrow()
    s.close()
  })
  it('continues after an interruption without losing or repeating anything', () => {
    const s = new Store(join(dir, 'c.db'), dir)
    const id = s.createSession('L', 'en', 'zh')
    expect(s.resumePoint(id)).toEqual({ startMs: 0, nextId: 1, unfinished: [] })
    s.saveSegment(id, { ...segs[0], t0: 0, t1: 5000, spk: 1 })
    s.saveSegment(id, { ...segs[0], id: 2, t0: 5000, t1: 9000, done: false, spk: 1 })
    s.setProgress(id, 7000, 20_000)
    const p = s.resumePoint(id)
    expect([p.startMs, p.nextId, p.unfinished.map((x) => x.id)]).toEqual([9000, 3, [2]])
    s.setProgress(id, 15_000, 20_000)
    expect(s.resumePoint(id).startMs).toBe(15_000)
    expect(s.session(id)).toMatchObject({ incomplete: true, durationMs: 20_000 })
    s.setComplete(id)
    expect(s.session(id)!.incomplete).toBe(false)
    s.close()
  })
  it('learns the length of a session from its recording after a crash', () => {
    const p = join(dir, 'd.db')
    const a = new Store(p, dir)
    const id = a.createSession('L', 'en', 'zh')
    writeFileSync(a.audioPath(id), Buffer.alloc(44 + 32_000 * 7))
    a.close()
    const b = new Store(p, dir)
    expect(b.session(id)).toMatchObject({ incomplete: true, durationMs: 7000 })
    b.close()
  })
  it('deletes the working copy when no recording is wanted', () => {
    const s = new Store(join(dir, 'e.db'), dir)
    const id = s.createSession('L', 'en', 'zh', false)
    writeFileSync(s.audioPath(id), 'x')
    s.ensureSpeaker(id, 1, null)
    s.saveSample(id, 1, new Int16Array(10))
    s.setComplete(id)
    expect(s.session(id)!.hasAudio).toBe(false)
    expect(s.samples(id)).toHaveLength(0)
    s.close()
  })
  it('numbers, names, merges, remembers and forgets voices', () => {
    const s = new Store(join(dir, 'f.db'), dir)
    const id = s.createSession('L', 'en', 'zh')
    expect(s.ensureSpeaker(id, 5, null)).toBe(true)
    expect(s.ensureSpeaker(id, 5, null)).toBe(false)
    s.ensureSpeaker(id, 2, null)
    expect(s.speakers(id).map((x) => [x.id, x.no])).toEqual([[5, 1], [2, 2]])
    s.saveSample(id, 5, Int16Array.of(1, -2, 3))
    expect(s.enrol(id, 5)).toBeNull() // no name yet
    s.saveSpeaker(id, { id: 5, name: 'Ada', role: 'teacher' })
    const p = s.enrol(id, 5)!
    expect([...s.personSample(p.id)!]).toEqual([1, -2, 3])
    s.saveSegment(id, { ...segs[0], spk: 2 })
    s.mergeSpeakers(id, 2, 5)
    expect(s.segments(id)[0].spk).toBe(5)
    const next = s.createSession('M', 'en', 'zh')
    s.ensureSpeaker(next, 1, p.id)
    expect(s.speakers(next)[0]).toMatchObject({ name: 'Ada', role: 'teacher', personId: p.id })
    s.deletePerson(p.id)
    // No copy of the voice stays behind in the lectures it was heard in.
    expect(s.speakers(id).find((x) => x.id === 5)).toMatchObject({ name: 'Ada', personId: null, hasSample: false })
    expect(s.samples(id).some((x) => x.id === 5)).toBe(false)
    expect(s.personSample(p.id)).toBeNull()
    expect(s.speakers(next)[0]).toMatchObject({ name: 'Ada', personId: null })
    s.close()
  })
  it('never writes over what the user corrected', () => {
    const s = new Store(join(dir, 'g.db'), dir)
    const id = s.createSession('L', 'en', 'zh')
    s.saveSegment(id, { ...segs[0], spk: 1 })
    s.ensureSpeaker(id, 1, null)
    s.ensureSpeaker(id, 2, null)
    s.editSegment(id, 1, { src: 'A and B' })
    s.editSegment(id, 1, { spk: 2 })
    s.editSegment(id, 1, { spk: 99 }) // nobody
    s.saveSegment(id, { ...segs[0], tgt: 'new', spk: 1 }) // the engine is still at work
    expect(s.segments(id)[0]).toMatchObject({ src: 'A and B', tgt: 'new', spk: 2, edited: 5 })
    expect(s.editSegment(id, 1, { tgt: 'mine' })).toEqual(s.segments(id)[0])
    expect(s.editSegment(id, 77, { tgt: 'mine' })).toBeNull()
    s.close()
  })
  it('knows which transcripts are older than the record of corrections', () => {
    const p = join(dir, 'old.db')
    let s = new Store(p, dir)
    const old = s.createSession('Old', 'en', 'zh')
    s.close()
    const db = new DatabaseSync(p)
    db.exec('ALTER TABLE segments DROP COLUMN edited; ALTER TABLE sessions DROP COLUMN old_edits; PRAGMA user_version = 0')
    db.close()
    s = new Store(p, dir)
    const now = s.createSession('New', 'en', 'zh')
    s.close()
    s = new Store(p, dir)
    expect([old, now].map((id) => s.session(id)!.oldEdits)).toEqual([true, false])
    s.close()
  })
  it('leaves nothing of a deleted voice in the database files', () => {
    const p = join(dir, 'voice.db')
    const s = new Store(p, dir)
    const id = s.createSession('L', 'en', 'zh')
    const voice = Int16Array.from({ length: 20_000 }, (_, i) => (i * 7919) % 30_011)
    s.saveSample(id, 1, voice)
    s.ensureSpeaker(id, 1, null)
    s.saveSpeaker(id, { id: 1, name: 'Ada', role: null })
    const person = s.enrol(id, 1)!
    const needle = Buffer.from(voice.buffer, 20_000, 64)
    const found = (): boolean => [p, `${p}-wal`].some((f) => existsSync(f) && readFileSync(f).includes(needle))
    expect(found()).toBe(true)
    s.deletePerson(person.id)
    expect(found()).toBe(false)
    s.close()
  })
  it('makes a second transcript beside the first and exchanges them only when it is complete', () => {
    const p = join(dir, 'h.db')
    let s = new Store(p, dir)
    const id = s.createSession('Lecture', 'en', 'zh')
    const cap = (n: number, src: string, spk: number): Segment => ({ id: n, t0: n * 3000, t1: n * 3000 + 2000, src, tgt: src, done: true, spk })
    ;[cap(1, 'helo', 1), cap(2, 'my text', 1), cap(3, 'by', 2)].forEach((c) => s.saveSegment(id, c))
    s.ensureSpeaker(id, 1, null)
    s.ensureSpeaker(id, 2, null)
    s.saveSpeaker(id, { id: 2, name: 'Ada', role: null })
    s.editSegment(id, 2, { src: 'My text.' })
    writeFileSync(s.audioPath(id), Buffer.alloc(44 + 32 * 12_000))
    expect(s.createRedo(id)).toBeNull() // still being transcribed for the first time
    s.setComplete(id)
    const redo = s.createRedo(id)!
    expect(s.createRedo(id)).toBe(redo)
    expect(s.audioPath(redo)).toBe(s.audioPath(id))
    s.saveSegment(redo, cap(1, 'Hello.', 5))
    s.setProgress(redo, 5000, 12_000)
    s.close()

    s = new Store(p, dir) // the app was closed in between
    expect(s.sessions().map((x) => x.id)).toEqual([id])
    expect(s.sessions('Hello')).toEqual([])
    expect(s.session(id)).toMatchObject({ redoMs: 5000, incomplete: false, hasPrevious: false })
    expect(s.resumePoint(redo)).toMatchObject({ startMs: 5000, nextId: 2 })
    expect(s.segments(id)[0].src).toBe('helo')
    s.saveSegment(redo, cap(2, 'Wrong.', 5))
    s.saveSegment(redo, cap(3, 'Bye.', 6))
    s.saveSegment(redo, { ...cap(4, 'One more.', 7), t1: 14_900 })
    for (const n of [5, 6, 7]) s.ensureSpeaker(redo, n, null)
    s.saveSample(redo, 7, Int16Array.from([1, 2, 3]))
    s.applyRedo(redo)
    expect(s.segments(id).map((x) => [x.src, x.spk])).toEqual([['Hello.', 1], ['My text.', 1], ['Bye.', 2], ['One more.', 3]])
    expect(s.speakers(id).map((x) => [x.id, x.name, x.hasSample])).toEqual([[1, '', false], [2, 'Ada', false], [3, '', true]])
    expect(s.session(id)).toMatchObject({ redoMs: null, hasPrevious: true, hasAudio: true })
    s.swapPrevious(id)
    expect(s.segments(id).map((x) => x.src)).toEqual(['helo', 'My text.', 'by'])
    expect(s.segments(id)[1].edited).toBe(1)
    expect(s.speakers(id).map((x) => x.id)).toEqual([1, 2])
    s.swapPrevious(id)
    expect(s.segments(id).map((x) => x.src)).toEqual(['Hello.', 'My text.', 'Bye.', 'One more.'])
    expect(s.speakers(id)).toHaveLength(3)

    const again = s.createRedo(id)!
    s.deleteSession(again) // given up
    expect(s.session(id)!.hasAudio).toBe(true)
    const empty = s.createRedo(id)!
    expect(s.applyRedo(empty)).toBeNull()
    expect(s.segments(id)).toHaveLength(4)
    s.createRedo(id)
    s.deleteSession(id)
    expect(s.sessions()).toEqual([])
    s.close()
  })
  it('puts own terms before built-in ones and removes duplicates', () => {
    const s = new Store(join(dir, 'b.db'), dir)
    s.saveGlossary({ id: '', name: 'Mine', enabled: true, builtin: false, terms: [{ src: 'Rank', tgt: '秩!' }, { src: ' ', tgt: 'x' }] })
    s.saveGlossary({ ...s.glossaries().find((g) => g.id === 'math')!, enabled: true })
    const t = s.activeTerms()
    expect(t[0]).toEqual({ src: 'Rank', tgt: '秩!' })
    expect(t.filter((x) => x.src.toLowerCase() === 'rank')).toHaveLength(1)
    s.close()
  })
})

describe('audio', () => {
  it('follows a recording that is still growing', async () => {
    const p = join(dir, 'grow.wav')
    const w = await WavWriter.create(p, () => {})
    const r = await RecordingReader.open(p, 0)
    expect((await r.next(100)).length).toBe(0)
    w.write(Int16Array.from({ length: 1600 }, (_, i) => i))
    await vi.waitFor(async () => expect(await r.endMs()).toBe(100))
    expect((await r.next(60)).length).toBe(960)
    expect((await r.next(60))[0]).toBe(960)
    expect(r.posMs).toBe(100)
    expect((await r.slice(50, 51))[0]).toBeCloseTo(800 / 32768)
    await w.close()
    // A second writer, as after a crash, continues the same file.
    const again = await WavWriter.create(p, () => {})
    expect(again.durationMs).toBe(100)
    again.write(Int16Array.of(7))
    await again.close()
    expect([...(await r.next(10))]).toEqual([7])
    await r.close()
  })
  it('returns the right slice after the ring buffer wrapped', () => {
    const h = new AudioHistory(1)
    for (let i = 0; i < 5; i++) h.push(new Float32Array(8000).fill(i))
    expect(h.endMs).toBe(2500)
    expect([...new Set(h.slice(1500, 2500))]).toEqual([3, 4])
    expect(h.slice(0, 1600).length).toBe(1600)
  })
  it('finds the gap between two words', () => {
    const h = new AudioHistory(5)
    h.push(Float32Array.from({ length: 32000 }, (_, i) => (i > 15000 && i < 16500 ? 0 : Math.sin(i / 5))))
    expect(h.quietest(500, 1500, 1000)).toBeGreaterThan(937)
    expect(h.quietest(500, 1500, 1000)).toBeLessThan(1032)
  })
  it('appends to an existing recording after a restart', async () => {
    const p = join(dir, 'r.wav')
    const fail = (e: Error): never => { throw e }
    for (let i = 0; i < 2; i++) {
      const w = await WavWriter.create(p, fail)
      w.write(new Int16Array(16000).fill(i + 1))
      await w.close()
    }
    const b = readFileSync(p)
    expect(b.length).toBe(44 + 64000)
    expect(b.readUInt32LE(40)).toBe(64000)
    expect([b.readInt16LE(44), b.readInt16LE(44 + 32000)]).toEqual([1, 2])
  })
})

describe('catalog', () => {
  it('is consistent', () => {
    expect(new Set(MODELS.map((m) => m.id)).size).toBe(MODELS.length)
    for (const m of MODELS) expect(m.sha256).toMatch(/^[0-9a-f]{64}$/)
    for (const t of Object.values(TIERS)) expect(tierModels(t.id).length).toBeGreaterThanOrEqual(3)
    expect([16376, 12282, 8188, 6000, 2000, 0].map(recommendTier)).toEqual(['quality', 'balanced', 'balanced', 'light', 'cpu', 'cpu'])
  })
  it('uses the accurate second pass for files and the quick one live on a processor', () => {
    const both = (): boolean => true
    expect(pickRefiner('cpu', true, both)).toBe('refine')
    expect(pickRefiner('cpu', false, both)).toBe('refine-n')
    expect(pickRefiner('balanced', false, both)).toBe('refine')
    expect(pickRefiner('cpu', true, (id) => id === 'refine-n')).toBe('refine-n')
    expect(pickRefiner('cpu', false, () => false)).toBeUndefined()
  })
  it('uses other second-pass models for Chinese', () => {
    const all = (): boolean => true
    expect(pickRefiner('light', false, all, 'zh')).toBe('refine-s')
    expect(pickRefiner('cpu', false, all, 'zh')).toBe('refine-n')
    expect(pickWording('cpu', all, 'zh')).toBe('refine-s')
    expect(pickRefiner('balanced', false, all, 'zh')).toBe('refine-l')
    expect(pickRefiner('balanced', false, (id) => id === 'refine', 'zh')).toBe('refine')
    // Files need word times, which only the Cohere models have.
    expect([pickRefiner('balanced', true, all, 'zh'), pickWording('balanced', all, 'zh')]).toEqual(['refine-n', 'refine-l'])
    expect(pickWording('balanced', (id) => id === 'refine-l', 'zh')).toBeUndefined()
    expect(pickWording('balanced', all, 'en')).toBeUndefined()
    expect(tierModels('cpu').some((m) => m.id === 'refine-s')).toBe(false)
    expect(tierModels('cpu', 'zh').some((m) => m.id === 'refine-s')).toBe(true)
  })
  it('has no empty or duplicate built-in terms', () => {
    for (const g of BUILTIN_GLOSSARIES) {
      expect(g.terms.length).toBeGreaterThan(40)
      expect(g.terms.every((t) => t.src && t.tgt)).toBe(true)
      expect(new Set(g.terms.map((t) => t.src.toLowerCase())).size).toBe(g.terms.length)
    }
  })
})
