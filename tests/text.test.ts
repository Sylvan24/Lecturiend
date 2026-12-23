import { describe, expect, it } from 'vitest'
import { chooseTranscript, commonPrefix, distance, dropOpenWord, isLooping, maskTail, matchTerms, repairEdges, stripFillers } from '../src/engine/text'
import { buildPrompt } from '../src/engine/translator'

describe('transcript choice', () => {
  const heard = 'the eigen value of this matrix is always positive'
  it('takes the refined text when it agrees', () => {
    expect(chooseTranscript(heard, 'The eigenvalue of this matrix is always positive.')).toBe('The eigenvalue of this matrix is always positive.')
  })
  it('keeps the stream when the refiner is empty, loops, truncates or invents', () => {
    expect(chooseTranscript(heard, '')).toBe(heard)
    expect(chooseTranscript(heard, 'the matrix '.repeat(8))).toBe(heard)
    expect(chooseTranscript(heard, 'The.')).toBe(heard)
    expect(chooseTranscript(heard, 'Thanks for watching and please subscribe to us today')).toBe(heard)
  })
  it('puts back a clipped first or last word', () => {
    expect(repairEdges('the task that we proposed', 'Task that we proposed.')).toBe('The task that we proposed.')
    expect(repairEdges('and then we proposed it', 'And then we proposed.')).toBe('And then we proposed it.')
    expect(repairEdges('the task that we proposed', 'The task that we proposed.')).toBe('The task that we proposed.')
  })
})

describe('text helpers', () => {
  it('detects loops but accepts normal repetition', () => {
    expect(isLooping('no no no no no no no')).toBe(true)
    expect(isLooping('very very important and very very useful')).toBe(false)
    expect(isLooping('我们我们我们我们我们')).toBe(true)
  })
  it('measures distance per word, or per character in Chinese', () => {
    expect(distance('a b c d', 'a b x d')).toBe(0.25)
    expect(distance('特征值', '特征向')).toBeCloseTo(1 / 3)
  })
  it('strips hesitation but not words that contain it', () => {
    expect(stripFillers('And uh, borrowing um is ah common.')).toBe('And borrowing is common.')
    expect(stripFillers('The umbrella term')).toBe('The umbrella term')
    expect(stripFillers('Um.')).not.toMatch(/um/i)
  })
  it('drops an open word and masks the unstable tail', () => {
    expect(dropOpenWord('words from one la')).toBe('words from one')
    expect(dropOpenWord('words from one.')).toBe('words from one.')
    expect(maskTail('我们已发布的数据集')).toBe('我们已发')
    expect(maskTail('one two three four')).toBe('one two')
    expect(maskTail('')).toBe('')
  })
  it('keeps surrogate pairs whole', () => {
    expect(commonPrefix('a😀', 'a😁')).toBe('a')
  })
})

describe('glossary matching', () => {
  const terms = [
    { src: 'ring', tgt: '环' },
    { src: 'normal subgroup', tgt: '正规子群' },
    { src: 'subgroup', tgt: '子群' },
    { src: 'IT', tgt: '信息技术' }
  ]
  it('matches whole words, plurals, and the longest term first', () => {
    expect(matchTerms('Every normal subgroup of these rings', terms).map((t) => t.src)).toEqual(['normal subgroup', 'ring'])
    expect(matchTerms('Bring it during spring', terms)).toEqual([])
  })
  it('survives terms with special characters', () => {
    expect(matchTerms('we use C++ here', [{ src: 'C++', tgt: 'C++' }])).toHaveLength(1)
  })
  it('writes terms and context in the trained format', () => {
    const p = buildPrompt({ text: 'A ring.', background: 'Algebra.', terms: [terms[0]] }, 'zh')
    expect(p).toContain('ring 翻译成 环')
    expect(p).toContain('【背景信息】\nAlgebra.')
    expect(buildPrompt({ text: '环', background: '', terms: [] }, 'en')).toContain('into English')
  })
})
