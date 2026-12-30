import { describe, expect, it } from 'vitest'
import { distinctive, sentenceBorder, agreedWords, continueText, credible, extendsText, units, wholeWords, missingTail, chooseTranscript, commonPrefix, distance, dropOpenWord, isLooping, maskTail, matchTerms, repairEdges, stripFillers, withBeginning, withoutRepeated, restoreTerms } from '../src/engine/text'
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
  it('accepts English words that the stream has omitted within Chinese speech', () => {
    expect(units('如果有smartphone的话')).toEqual(['如', '果', '有', 'smartphone', '的', '话'])
    for (const [stream, refined] of [
      ['那如果有话, 其实', '那如果有smartphone的话，其实。'],
      ['那个买, 如果买的起的话, 我觉得', '那个economic status，就是买不买得起这个smartphone给小朋友。如果买得起的话，我觉得。']
    ]) expect(chooseTranscript(stream, refined)).toBe(refined)
  })
  it('accepts a sentence that the stream has not recognized only if it is credible', () => {
    const said = 'Why did you choose Hong Kong instead of all other foreign countries?'
    expect(chooseTranscript('那有出来', said, { confidence: 0.9, ms: 8000 })).toBe(said)
    expect(chooseTranscript('那有出来', said, { confidence: 0.2, ms: 8000 })).toBe('那有出来')
    // The stream has recognized enough words for this duration.
    expect(chooseTranscript('那有出来', said, { confidence: 0.9, ms: 2000 })).toBe('那有出来')
    expect(credible(said, { confidence: null, ms: 4000 })).toBe(true)
    expect(credible(said, { confidence: null, ms: 500 })).toBe(false)
    expect(credible('嗯。', { confidence: null, ms: 4000 })).toBe(false)
  })
  it('prefers a complete text without letters of other languages', () => {
    expect(chooseTranscript('咸水鳄的主要栖息地', '咸水น的主要栖息地。')).toBe('咸水鳄的主要栖息地')
    expect(chooseTranscript('咸水น的主要栖息地', '咸水鳄的主要栖息地。')).toBe('咸水鳄的主要栖息地。')
    expect(chooseTranscript('误差是 β 的函数', '误差是β的函数。')).toBe('误差是β的函数。')
  })
  it('restores a clipped first or last word', () => {
    expect(repairEdges('the task that we proposed', 'Task that we proposed.')).toBe('The task that we proposed.')
    expect(repairEdges('and then we proposed it', 'And then we proposed.')).toBe('And then we proposed it.')
    expect(repairEdges('the task that we proposed', 'The task that we proposed.')).toBe('The task that we proposed.')
  })
  it('completes a last word that the border has divided', () => {
    expect(repairEdges('that arises if we have this outcome', 'That arises if we have this out.')).toBe('That arises if we have this outcome.')
    // Different forms of a word are decided by the more accurate model.
    expect(repairEdges('and these are the values', 'And these are the value.')).toBe('And these are the value.')
  })
})

describe('border between two captions', () => {
  it('removes words that were heard at the end of the previous caption', () => {
    expect(withoutRepeated("so that's a trivial property.", "but at higher levels you're", "Property, but at higher levels, you're")).toBe("But at higher levels, you're")
    expect(withoutRepeated('to the end of it', 'there are two', 'Of it, there are two.')).toBe('There are two.')
    expect(withoutRepeated('这是矩阵', '它的秩是二', '阵，它的秩是二。')).toBe('它的秩是二。')
  })
  it('retains a beginning that was heard before the captions were divided', () => {
    const earlier = 'It would be cool, like, to not have neighbors upstairs.'
    const stream = 'it would be cool like to not have neighbors upstairs yeah'
    expect(withBeginning(earlier, stream, 'Who like do not have neighbors upstairs? Yeah.')).toBe('It would be cool, like, to not have neighbors upstairs? Yeah.')
    expect(withBeginning('它的秩是二，所以可逆', '它的秩是二所以可逆', '的秩是二，所以可逆。')).toBe('它的秩是二，所以可逆。')
    expect(withBeginning("It'd be cool, like, to not have neighbors upstairs.", stream, 'Who like do not have neighbors upstairs?')).toBe("It'd be cool, like, to not have neighbors upstairs?")
    // No change without confirmation by the stream, with the same beginning, or without common words.
    expect(withBeginning(earlier, 'who would like to not have neighbors', 'Who like do not have neighbors?')).toBe('Who like do not have neighbors?')
    expect(withBeginning(earlier, stream, 'It would be great to not have neighbors.')).toBe('It would be great to not have neighbors.')
    expect(withBeginning(earlier, stream, 'Who knows?')).toBe('Who knows?')
  })
  it('keeps words that the speaker repeats, and all other text', () => {
    expect(withoutRepeated('It is a property.', 'property taxes are', 'Property taxes are')).toBe('Property taxes are')
    expect(withoutRepeated('It is well', 'you know that', 'Well, he knows that')).toBe('Well, he knows that')
    expect(withoutRepeated('', 'you know', 'Well, you know')).toBe('Well, you know')
    expect(withoutRepeated('It is well', 'you', 'Well')).toBe('Well')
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
  it('removes words that are started again, but no intended repetition', () => {
    expect(stripFillers("they, they, they're not children")).toBe("they're not children")
    expect(stripFillers('And you, you look at, uh, at the leaves.')).toBe('And you look at the leaves.')
    expect(stripFillers("I, I don't know")).toBe("I don't know")
    for (const s of ['No, no, that is wrong.', 'one, one, two', 'very, very large', 'if it is, it is', 'all men, mental']) expect(stripFillers(s)).toBe(s)
  })
  it('removes an incomplete word and masks the unstable end', () => {
    expect(dropOpenWord('words from one la')).toBe('words from one')
    expect(dropOpenWord('words from one.')).toBe('words from one.')
    expect(maskTail('我们已发布的数据集')).toBe('我们已发')
    expect(maskTail('one two three four')).toBe('one two')
    expect(maskTail('')).toBe('')
  })
  it('finds the sentence end that belongs to a divided source', () => {
    expect(sentenceBorder('先看定义。然后看例子', 0.5)).toBe(5)
    expect(sentenceBorder('It is 3.5 here. Then we go on. And on', 0.8)).toBe(31)
    expect(sentenceBorder('先看定义。然后看例子以及习题的答案和证明', 0.8)).toBeNull()
    expect(sentenceBorder('先看定义，然后看例子。', 0.5)).toBeNull()
  })
  it('continues a corrected text with newer words of the stream', () => {
    expect(continueText('The eigenvalue is positive.', 'the eigen value is positive and real')).toBe('The eigenvalue is positive and real')
    expect(continueText('The eigenvalue is positive.', 'the eigen value is')).toBe('The eigenvalue is positive.')
    expect(continueText('Thanks for watching.', 'we now turn to the next slide')).toBe('we now turn to the next slide')
  })
  it('reuses only whole words of an earlier translation', () => {
    expect(agreedWords('The main habitat of the', 'The main habit is')).toBe('The main')
    expect(agreedWords('这是主要的', '这是主题')).toBe('这是主')
    expect(agreedWords('in Crockhampt', 'in Crockhampt', true)).toBe('in')
    expect(wholeWords('Artificial intelligence', 15)).toBe('Artificial')
    expect(extendsText('we have two', 'We have two, and')).toBe(true)
    expect(extendsText('we have two', 'we have ten and')).toBe(false)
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

describe('distinctive', () => {
  it('accepts technical terms in English', () => {
    for (const t of ['semaphore', 'mutex', 'cache coherence', "Bayes' theorem", 'backpropagation', 'F1 score', 'big O notation']) expect(distinctive(t), t).toBe(true)
  })
  it('rejects common words, words of one syllable and Chinese', () => {
    for (const t of ['queue', 'heap', 'node', 'trace', 'process', '信号量', 'NP 完全', '']) expect(distinctive(t), t).toBe(false)
  })
})
