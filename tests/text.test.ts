import { describe, expect, it } from 'vitest'
import { missingTail, chooseTranscript, commonPrefix, distance, dropOpenWord, isLooping, maskTail, matchTerms, repairEdges, stripFillers, restoreTerms } from '../src/engine/text'
import { buildPrompt, templateOf } from '../src/engine/translator'

describe('transcript selection', () => {
  const heard = 'the eigen value of this matrix is always positive'
  it('selects the refined text if both agree', () => {
    expect(chooseTranscript(heard, 'The eigenvalue of this matrix is always positive.')).toBe('The eigenvalue of this matrix is always positive.')
  })
  it('keeps the streaming text if the refined text is implausible', () => {
    expect(chooseTranscript(heard, '')).toBe(heard)
    expect(chooseTranscript(heard, 'the matrix '.repeat(8))).toBe(heard)
    expect(chooseTranscript(heard, 'The.')).toBe(heard)
    expect(chooseTranscript(heard, 'Thanks for watching and please subscribe to us today')).toBe(heard)
  })
  it('restores a clipped first or last word', () => {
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
  it('removes hesitation sounds but not words that contain them', () => {
    expect(stripFillers('And uh, borrowing um is ah common.')).toBe('And borrowing is common.')
    expect(stripFillers('The umbrella term')).toBe('The umbrella term')
    expect(stripFillers('呃，就是说，过拟合呢，嗯，其实就是背下来了。')).toBe('就是说，过拟合呢，其实就是背下来了。')
    expect(stripFillers('总额，还有金额。')).toBe('总额，还有金额。')
    expect(stripFillers('Um.')).not.toMatch(/um/i)
  })
  it('removes an incomplete word and masks the unstable end', () => {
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
  it('handles terms with special characters', () => {
    expect(matchTerms('we use C++ here', [{ src: 'C++', tgt: 'C++' }])).toHaveLength(1)
  })
  it('formats terms and context as in the training data', () => {
    const p = buildPrompt({ text: 'A ring.', background: 'Algebra.', terms: [terms[0]] }, 'zh')
    expect(p).toContain('ring 翻译成 环')
    expect(p).toContain('【背景信息】\nAlgebra.')
    expect(buildPrompt({ text: '环', background: '', terms: [] }, 'en')).toContain('into English')
  })
})

describe('restoreTerms', () => {
  const fix = (stream: string, refined: string, ...terms: string[]): string => restoreTerms(stream, refined, terms)
  it('restores a term confirmed by the stream', () => {
    expect(fix('we compare it with BETO on both sets', 'We compare it with Beta on both sets.', 'BETO')).toBe('We compare it with BETO on both sets.')
    expect(fix('这个 矩阵 的 特征值 是 三', '这个矩阵的特征指是三。', '特征值')).toBe('这个矩阵的特征值是三。')
  })
  it('joins split terms', () => {
    expect(fix('', 'We present Kinya Bert for Kenya Rwanda text.', 'KinyaBERT', 'BERT', 'Kinyarwanda')).toBe('We present KinyaBERT for Kinyarwanda text.')
  })
  it('never removes neighboring words', () => {
    for (const s of ['two gigabytes of Kinyarwanda text', "Richmond's first team", 'the user utterance is translated into a program', 'syntax trees or semantic role labelling'])
      expect(fix(s, s, 'Kinyarwanda', 'Richmond', 'Translate', 'Semantic')).toBe(s)
  })
  it('leaves ordinary words unchanged', () => {
    expect(fix('put glue on the paper', 'Put glue on the paper.', 'NLP', 'BLEU')).toBe('Put glue on the paper.')
    expect(fix('we heard nlp here', 'We heard another word there and here.', 'NLP')).toBe('We heard another word there and here.')
    expect(fix('', 'The realm of physics. Realm is a word.', 'REALM')).toBe('The realm of physics. Realm is a word.')
  })
})

describe('chat template', () => {
  it('detects the supported translation models only', () => {
    expect(templateOf("{% if message['role'] == 'user' %}<｜hy_User｜>{{ message['content'] }}")?.ask).toBe('<｜hy_Assistant｜>')
    expect(templateOf("{% set content = '<|startoftext|>' + content + '<|extra_0|>' %}")?.next).toBe('<|eos|><|startoftext|>')
    expect(templateOf('{{ messages }}')).toBeNull()
  })
})

describe('missing words', () => {
  it('finds the words that an incomplete transcript lacks', () => {
    expect(missingTail('so this is the first', 'So this is the first example.')).toEqual(['example'])
    expect(missingTail('so this is a first example', 'So this is the first example.')).toEqual([])
    expect(missingTail('今天我们讲特', '今天我们讲特征值。')).toEqual(['征', '值'])
    // A different last word counts as recognized.
    expect(missingTail('we need fooled', 'We need fuel.')).toEqual([])
  })
})
