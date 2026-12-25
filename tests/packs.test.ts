import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { matchTerms } from '../src/engine/text'
import { chineseName, csvRows, parsePack } from '../src/main/pack-formats'
import { Store } from '../src/main/store'
import { TERM_PACKS } from '../src/shared/packs'
import type { GlossaryTerm } from '../src/shared/types'

const dir = mkdtempSync(join(tmpdir(), 'lecturiend-packs-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const pack = (id: string): (typeof TERM_PACKS)[number] => TERM_PACKS.find((p) => p.id === id)!

describe('downloaded term lists', () => {
  it('reads quoted fields, line breaks and a byte order mark', () => {
    expect([...csvRows('\ufeffa,"b, ""c"""\r\n1,"two\nlines"\r\n')]).toEqual([['a', 'b, "c"'], ['1', 'two\nlines']])
  })

  it('removes annotations from Chinese names and keeps the first synonym', () => {
    expect(['内存[储器]', '有限[的]', '解压[缩]【动】', '﹡吸附质', '年龄锥体；年龄金字塔', '食草(放牧)', '蝙蝠 〈动物〉', 'dynamics'].map(chineseName))
      .toEqual(['内存储器', '有限', '解压缩', '吸附质', '年龄锥体', '食草', '蝙蝠', ''])
  })

  it('uses the terms of mainland China and omits everyday words', async () => {
    const csv = '序號,英文名稱,中文名稱,中國大陸譯名,來源網站\r\n1,program,程式,程序,x\r\n2,Inheritance; heredity,遺傳,遗传,x\r\n3,set,集合,集合,x\r\n3,features,特徵,特征,x\r\n4,"acid, strong",強酸,强酸,x\r\n5,adjoint matrix {= adjugate},伴隨矩陣,伴随矩阵,x\r\n6,empty,空,,x'
    expect(await parsePack(pack('math'), [csv])).toEqual([
      { src: 'Inheritance', tgt: '遗传' },
      { src: 'heredity', tgt: '遗传' },
      { src: 'adjoint matrix', tgt: '伴随矩阵' }
    ])
  })

  it('selects one subject of a dictionary and rejects unusual meanings of general words', async () => {
    const csv = [
      'word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio',
      'emigration,,,n. 移民\\n[医] 血细胞渗出,,,,,9000,9000,,,',
      'leukocyte,,,n. 白细胞\\n[医] 白细胞,,,,,20000,20000,,,',
      'statute law,,,[法] 成文法,,,,,,,,,',
      'pleural effusion,,,"[医] 胸腔积液, 胸膜渗漏",,,,,,,,,'
    ].join('\n')
    expect(await parsePack(pack('medicine'), [csv])).toEqual([{ src: 'leukocyte', tgt: '白细胞' }, { src: 'pleural effusion', tgt: '胸腔积液' }])
  })

  it('returns nothing for an error page', async () => {
    for (const p of [pack('math'), pack('law'), pack('ai')]) expect(await parsePack(p, ['<html><body>Not found, sorry</body></html>'])).toEqual([])
  })

  it('has unique identifiers and only encrypted addresses', () => {
    expect(new Set(TERM_PACKS.map((p) => p.id)).size).toBe(TERM_PACKS.length)
    for (const p of TERM_PACKS) for (const u of [p.page, ...p.files.map((f) => f.url)]) expect(new URL(u).protocol).toBe('https:')
  })
})

describe('storage of term lists', () => {
  it('keeps them apart from user glossaries and uses them for translation only', () => {
    const s = new Store(join(dir, 'a.db'), dir)
    s.saveGlossary({ id: '', name: 'Mine', enabled: true, builtin: false, terms: [{ src: 'kernel', tgt: '核' }] })
    s.savePack('math', 'Mathematics', [{ src: 'kernel', tgt: '核函数' }, { src: 'adjoint matrix', tgt: '伴随矩阵' }])
    expect(s.glossaries().filter((g) => !g.builtin).map((g) => g.name)).toEqual(['Mine'])
    expect(s.packs()).toEqual([{ id: 'math', enabled: true, terms: 2 }])
    expect(s.activeTerms('en')).toEqual([{ src: 'kernel', tgt: '核' }, { src: 'adjoint matrix', tgt: '伴随矩阵', quiet: true }])
    s.enablePack('math', false)
    expect(s.activeTerms('en')).toHaveLength(1)
    s.removePack('math')
    expect(s.packs()).toEqual([])
    s.close()
  })

  it('reverses the direction for a lecture in Chinese', () => {
    const s = new Store(join(dir, 'b.db'), dir)
    s.saveGlossary({ id: '', name: 'Mine', enabled: true, builtin: false, terms: [{ src: '特征值', tgt: 'eigenvalue' }, { src: 'BERT', tgt: '' }] })
    s.savePack('math', 'Mathematics', [{ src: 'adjoint matrix', tgt: '伴随矩阵' }])
    expect(s.activeTerms('zh').map((t) => [t.src, t.tgt])).toEqual([['特征值', 'eigenvalue'], ['BERT', ''], ['伴随矩阵', 'adjoint matrix']])
    expect(s.activeTerms('en').map((t) => [t.src, t.tgt])).toEqual([['eigenvalue', '特征值'], ['BERT', ''], ['adjoint matrix', '伴随矩阵']])
    s.close()
  })
})

describe('matching in large lists', () => {
  /** Previous implementation, which tests every term. */
  function slow(text: string, terms: GlossaryTerm[], limit = 12): GlossaryTerm[] {
    const hits: GlossaryTerm[] = []
    let rest = text
    for (const t of [...terms].sort((a, b) => b.src.length - a.src.length)) {
      if (!t.tgt || !t.src) continue
      const e = t.src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const re = /[\u3400-\u9fff]/.test(t.src)
        ? new RegExp(e, 'gu')
        : new RegExp(`(?<![\\p{L}\\p{N}])${e}(?:s|es)?(?![\\p{L}\\p{N}])`, /^[A-Z0-9]{2,5}$/.test(t.src) ? 'gu' : 'giu')
      if (!re.test(rest)) continue
      hits.push(t)
      rest = rest.replace(re, ' ')
      if (hits.length >= limit) break
    }
    return hits
  }

  it('finds the same terms as an exhaustive search', () => {
    let seed = 7
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    const words = ['matrix', 'Matrix', 'class', 'classes', 'bus', 'C++', '.NET', 'BERT', 'bert', 'loss', 'losses', "Hooke's", 'K-means', 'Schrödinger', '矩', '阵', '特征', '值', 'p-value', 'x', 'gas']
    const phrase = (n: number): string => Array.from({ length: 1 + random(n) }, () => words[random(words.length)]).join(' ')
    const terms = Array.from({ length: 300 }, (_, i) => ({ src: phrase(3), tgt: String(i) }))
    for (let i = 0; i < 400; i++) {
      const text = phrase(9) + ['.', '', ', ', '?'][random(4)]
      expect(matchTerms(text, terms), text).toEqual(slow(text, terms))
    }
  })

  it('does not test every one of 20 000 terms', () => {
    const terms = Array.from({ length: 20_000 }, (_, i) => ({ src: `term${i % 5000} part${i}`, tgt: 'x' }))
    matchTerms('warm up', terms)
    const t0 = performance.now()
    for (let i = 0; i < 100; i++) matchTerms(`we discuss term${i} and the general structure of this argument in some detail`, terms)
    expect((performance.now() - t0) / 100).toBeLessThan(5)
  })
})
