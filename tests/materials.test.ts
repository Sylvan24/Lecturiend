import { strToU8, zipSync } from 'fflate'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { decodeText, extractChineseTerms, extractTerms, readMaterial } from '../src/main/materials'

// Every document here is made by the test.
const dir = mkdtempSync(join(tmpdir(), 'lecturiend-mat-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const put = (name: string, data: Uint8Array | string): string => {
  const p = join(dir, name)
  writeFileSync(p, data)
  return p
}
const word = (body: string): Uint8Array => zipSync({ 'word/document.xml': strToU8(`<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`) })
const p = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`

/** A PDF whose text is set in Chinese with a font that is not embedded, as Word and WPS often write it. */
function pdf(lines: string[], extra = ''): Buffer {
  const hex = (s: string): string => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')
  // Every line in two pieces, which must not be torn apart.
  const content = 'BT /F1 14 Tf 60 780 Td ' + lines.map((l) => `<${hex(l.slice(0, 3))}> Tj <${hex(l.slice(3))}> Tj 0 -24 Td`).join(' ') + ' ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /DW 1000 /FontDescriptor 7 0 R >>',
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>'
  ]
  let out = '%PDF-1.5\n'
  const at = objects.map((o, i) => {
    const here = out.length
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
    return here
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => String(a).padStart(10, '0') + ' 00000 n \n').join('')}`
  return Buffer.from(`${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${extra}>>\nstartxref\n${xref}\n%%EOF`, 'latin1')
}

const CHAPTER = [
  '第三章 特征值与特征向量',
  '矩阵的特征值反映线性变换的伸缩程度。',
  '求解特征多项式可以得到全部特征值。',
  '实对称矩阵的特征向量两两正交。',
  '奇异值分解适用于任意矩阵，与特征值分解不同。',
  '若特征多项式有重根，则需要检查特征向量的个数。',
  '奇异值分解常用于降维，特征多项式则很少直接计算。',
  '对协方差矩阵做奇异值分解，得到主成分。',
  '实对称矩阵可以正交对角化，协方差矩阵就是实对称矩阵。',
  '协方差矩阵的特征向量给出主成分的方向。'
]

describe('course material', () => {
  it('is read from Word: tables, text boxes once, breaks and characters by number', async () => {
    const box = `<w:p><mc:AlternateContent><mc:Choice><w:txbxContent>${p('Text box')}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>${p('Text box')}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:p>`
    const table = `<w:tbl><w:tr><w:tc>${p('eigenvalue')}</w:tc><w:tc>${p('特征值')}</w:tc></w:tr></w:tbl>`
    const f = put('讲义 第3章.docx', word(p('A&#38;B &#x7279;&#24449;') + `<w:p><w:r><w:t>one</w:t><w:tab/><w:t>two</w:t><w:br/><w:t>three</w:t></w:r></w:p>` + table + box))
    const lines = (await readMaterial(f)).split('\n').filter(Boolean)
    expect(lines).toEqual(['A&B 特征', 'one two', 'three', 'eigenvalue', '特征值', 'Text box'])
  })
  it('is read from PowerPoint in the order of the slides, without notes on the layout', async () => {
    const slide = (t: string): Uint8Array => strToU8(`<p:sld><a:p><a:r><a:t>${t}</a:t></a:r><a:br/><a:r><a:t>next</a:t></a:r></a:p></p:sld>`)
    const f = put('s.pptx', zipSync({ 'ppt/slides/slide10.xml': slide('ten'), 'ppt/slides/slide2.xml': slide('two'), 'ppt/slides/slide1.xml': slide('one'), 'ppt/slideLayouts/slideLayout1.xml': slide('Click to add title') }))
    expect((await readMaterial(f)).split('\n').filter(Boolean)).toEqual(['one', 'next', 'two', 'next', 'ten', 'next'])
  })
  it('is read from a Chinese PDF without tearing words apart', async () => {
    const text = await readMaterial(put('中文 课件.pdf', pdf(CHAPTER)))
    for (const l of CHAPTER.slice(1)) expect(text).toContain(l)
  })
  it('says why a document cannot be read', async () => {
    const ole = (stream: string): Uint8Array => Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600), Buffer.from(stream, 'utf16le')])
    await expect(readMaterial(put('locked.docx', ole('EncryptedPackage')))).rejects.toMatchObject({ reason: 'encrypted' })
    await expect(readMaterial(put('old.docx', ole('WordDocument')))).rejects.toMatchObject({ reason: 'old-format' })
    await expect(readMaterial(put('broken.docx', 'PK but not a zip'))).rejects.toThrow()
    await expect(readMaterial(put('broken.pdf', '%PDF-1.5 and nothing else'))).rejects.toThrow()
    expect(await readMaterial(put('empty.txt', ''))).toBe('')
    expect((await readMaterial(put('blank.docx', word('<w:p/>')))).trim()).toBe('')
  })
  it('is read in the encodings Windows uses', () => {
    const be = Buffer.from('\ufeff矩阵', 'utf16le').swap16()
    expect(decodeText(be).replace('\ufeff', '')).toBe('矩阵')
    expect(decodeText(Buffer.from('\ufeff矩阵', 'utf16le')).replace('\ufeff', '')).toBe('矩阵')
    expect(decodeText(Buffer.from([0xbe, 0xd8, 0xd5, 0xf3]))).toBe('矩阵')
  })
})

describe('terms in Chinese text', () => {
  it('are found whole, without everyday words', () => {
    const terms = extractChineseTerms(CHAPTER.join('\n'))
    for (const t of ['特征值', '特征向量', '特征多项式', '奇异值分解', '协方差矩阵', '实对称矩阵']) expect(terms).toContain(t)
    for (const t of ['征向量', '异值分解', '方差矩', '可以', '得到']) expect(terms).not.toContain(t)
  })
  it('are found quickly in a whole book', () => {
    const chars = [...new Set(CHAPTER.join('').replace(/[^\u3400-\u9fff]/g, ''))]
    let seed = 1
    const next = (): number => (seed = (seed * 48271) % 2147483647)
    const book = Array.from({ length: 12_000 }, () => (next() % 3 ? CHAPTER[next() % CHAPTER.length] : Array.from({ length: 20 }, () => chars[next() % chars.length]).join(''))).join('\n')
    const began = performance.now()
    expect(extractChineseTerms(book).length).toBeLessThanOrEqual(80)
    expect(performance.now() - began).toBeLessThan(15_000)
  })
  it('do not appear out of nothing', () => {
    expect(extractChineseTerms('')).toEqual([])
    expect(extractChineseTerms('Only English here.')).toEqual([])
    expect(extractTerms('')).toEqual([])
  })
})
