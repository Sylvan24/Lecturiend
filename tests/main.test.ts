import { strFromU8, unzipSync, strToU8, zipSync } from 'fflate'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AudioHistory, WavWriter } from '../src/engine/audio'
import { clock, render } from '../src/main/exporters'
import { decodeText, extractTerms, parseGlossary, readMaterial } from '../src/main/materials'
import { Store } from '../src/main/store'
import { MODELS, recommendTier, TIERS, tierModels } from '../src/shared/catalog'
import { BUILTIN_GLOSSARIES } from '../src/shared/glossaries'
import type { Segment, SessionInfo } from '../src/shared/types'

const dir = mkdtempSync(join(tmpdir(), 'lecturiend-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const info: SessionInfo = { id: 'x', title: 'Algebra <1>', startedAt: 0, durationMs: 9000, srcLang: 'en', tgtLang: 'zh', hasAudio: false, segmentCount: 2 }
const segs: Segment[] = [
  { id: 1, t0: 0, t1: 1500, src: 'A & B', tgt: '甲和乙', done: true },
  { id: 2, t0: 3_661_001, t1: 3_661_001, src: '=SUM(A1)', tgt: '', done: true }
]

describe('export', () => {
  it('formats time', () => expect(clock(3_661_001, ',')).toBe('01:01:01,001'))
  it('writes SRT with both languages and a minimum duration', () => {
    const s = render('srt', info, segs, 'both') as string
    expect(s).toContain('1\r\n00:00:00,000 --> 00:00:01,500\r\nA & B\r\n甲和乙\r\n')
    expect(s).toContain('01:01:01,001 --> 01:01:01,301')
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
  it('has no empty or duplicate built-in terms', () => {
    for (const g of BUILTIN_GLOSSARIES) {
      expect(g.terms.length).toBeGreaterThan(40)
      expect(g.terms.every((t) => t.src && t.tgt)).toBe(true)
      expect(new Set(g.terms.map((t) => t.src.toLowerCase())).size).toBe(g.terms.length)
    }
  })
})
