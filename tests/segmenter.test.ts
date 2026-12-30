import { describe, expect, it } from 'vitest'
import { lastInnerSentenceEnd, locateBoundary, missedWords, Segmenter, spokenMs, type Tok } from '../src/engine/segmenter'

/** One token per word with 300 ms each, unless a number specifies a gap. */
function toks(...parts: (string | number)[]): Tok[] {
  let t = 0
  const out: Tok[] = []
  for (const p of parts) {
    if (typeof p === 'number') t += p
    else
      for (const w of p.split(' ')) {
        out.push({ text: ' ' + w, t0: t, t1: t + 80 })
        t += 300
      }
  }
  return out
}

describe('Segmenter', () => {
  it('cuts after a sentence once the next word has started', () => {
    const s = new Segmenter()
    s.push(toks('this is the first complete sentence. And'))
    const c = s.next(0)
    expect(c).toMatchObject({ text: 'this is the first complete sentence.', reason: 'sentence' })
    expect(c?.nextT0).toBe(1800)
    expect(s.text).toBe('And')
  })

  it('does not cut at abbreviations, decimals or very short sentences', () => {
    const s = new Segmenter()
    s.push(toks('as shown by the famous Dr. Smith and'))
    expect(s.next(0)).toBeNull()
    const d = new Segmenter()
    d.push([...toks('the value of this constant is about'), { text: ' 3', t0: 2100, t1: 2180 }, { text: '.', t0: 2200, t1: 2280 }, { text: '14', t0: 2300, t1: 2380 }])
    expect(d.next(0)).toBeNull()
    const q = new Segmenter()
    q.push(toks('Right. So we'))
    expect(q.next(0)).toBeNull()
  })

  it('cuts at a pause, earlier if the sentence is complete', () => {
    const s = new Segmenter()
    s.push(toks('we will see that'))
    expect(s.quietMs(980 + 400, 2000)).toBe(400)
    expect(s.quietMs(980 + 700, 300)).toBe(300)
    expect(s.next(400)).toBeNull()
    expect(s.next(700)?.reason).toBe('pause')
    s.push(toks('that is all.'))
    expect(s.next(400)?.text).toBe('that is all.')
    s.push(toks('until here'))
    expect(s.next(300, 288)?.text).toBe('until here')
  })

  it('prefers a clause break if a sentence is too long', () => {
    const s = new Segmenter()
    s.push(toks('a b c d e f g h i j k l m n, o p q r s t u v w x y z aa bb cc dd ee ff gg hh ii jj kk ll mm nn oo pp'))
    const c = s.next(0)
    expect(c?.reason).toBe('length')
    expect(c?.text.endsWith('n,')).toBe(true)
  })

  it('never splits a word that consists of several tokens', () => {
    const s = new Segmenter({ minSentenceMs: 1400, pauseMs: 640, maxMs: 1000, minClauseMs: 100 })
    s.push([
      { text: ' trans', t0: 0, t1: 80 },
      { text: 'form', t0: 700, t1: 780 },
      { text: 'er', t0: 800, t1: 880 },
      { text: ' model', t0: 900, t1: 980 },
      { text: 's', t0: 1100, t1: 1180 }
    ])
    expect(s.next(0)?.text).toBe('transformer')
  })

  it('does not start a caption with punctuation that arrives after a cut', () => {
    const s = new Segmenter()
    s.push(toks('that is all'))
    expect(s.next(700)?.text).toBe('that is all')
    s.push([{ text: '.', t0: 900, t1: 980 }])
    expect(s.pending).toHaveLength(0)
    s.push([{ text: ',', t0: 1000, t1: 1080 }, { text: ' Now', t0: 1100, t1: 1180 }])
    expect(s.text).toBe('Now')
  })

  it('handles Chinese, which has no spaces', () => {
    const s = new Segmenter()
    s.push([...'今天我们讨论特征值。下'].map((c, i) => ({ text: c, t0: i * 200, t1: i * 200 + 80 })))
    expect(s.next(0)?.text).toBe('今天我们讨论特征值。')
  })

  it('preserves the input across all cuts', () => {
    const words = Array.from({ length: 400 }, (_, i) => `w${i}${i % 17 === 0 ? '.' : i % 7 === 0 ? ',' : ''}`)
    const all = toks(words.join(' '))
    const s = new Segmenter()
    const got: string[] = []
    for (const t of all) {
      s.push([t])
      for (let c = s.next(0); c; c = s.next(0)) got.push(c.text)
    }
    const f = s.flush()
    if (f) got.push(f.text)
    expect(got.join(' ')).toBe(words.join(' '))
  })
})

describe('length of a caption', () => {
  it('does not count long pauses within a sentence', () => {
    const at = (gap: number): Tok[] => Array.from({ length: 12 }, (_, i) => ({ text: ` word${i}`, t0: i * (400 + gap), t1: i * (400 + gap) + 400 }))
    expect(spokenMs([])).toBe(0)
    expect(spokenMs(at(100))).toBe(12 * 400 + 11 * 100)
    expect(spokenMs(at(5000))).toBe(12 * 400 + 11 * 600)
    // Speech without pauses reaches the same limit as before.
    const s = new Segmenter({ minSentenceMs: 1400, pauseMs: 640, maxMs: 9000, minClauseMs: 100 })
    s.push(at(5000).slice(0, 8))
    expect(s.next(0)).toBeNull()
    s.push(Array.from({ length: 20 }, (_, i) => ({ text: ` next${i}`, t0: 43_600 + i * 400, t1: 44_000 + i * 400 })))
    expect(s.next(0)).not.toBeNull()
  })
})

describe('sentence probing', () => {
  it('finds the last sentence end that is followed by text', () => {
    const t = 'Borrowing is common. For instance, e.g. this. And here'
    expect(t.slice(0, lastInnerSentenceEnd(t))).toBe('Borrowing is common. For instance, e.g. this.')
    expect(lastInnerSentenceEnd('Only one sentence.')).toBe(-1)
    expect(lastInnerSentenceEnd('about 3.14 times')).toBe(-1)
  })

  it('maps the boundary onto differently worded stream tokens', () => {
    const s = toks('all these are English words uh that we use in Spanish lexical borrowing is a type')
    const i = locateBoundary(s, 'All these are English words that we use in Spanish.', ' Lexical borrowing is a type')
    expect(s[i].text).toBe(' Spanish')
  })

  it('uses the first of two identical phrases if the boundary is there, although the stream has missed words before it', () => {
    const s = toks('so our sample space is here question how likely is that particular numerical value to occur so quathe were essentially asking is how likely is it')
    const head = 'So our sample space is here, the real numbers are here, and what we want to do is to ask the question,'
    const i = locateBoundary(s, head, " how likely is that particular numerical value to occur? So what we're essentially asking is how likely is it")
    expect(s[i]?.text ?? 'none').toBe(' question')
  })

  it('does not use the repetition of a phrase if the boundary itself is not recognizable', () => {
    const s = toks("what I'm pretty much getting there anyway to be honest like I said part of the but couldn't we I mean you probably I don't")
    const head = "what I'm s I'm, I'm pretty much getting there anyway, to be honest. I mean,"
    expect(locateBoundary(s, head, " I don't know. I guess so. I mean, it's more like part of the But well couldn't we? I mean")).toBe(-1)
  })

  it('waits while the stream has not reached the boundary', () => {
    const s = toks('the key is how likely is it')
    expect(locateBoundary(s, 'The key is how likely is it that we obtain an outcome, and', ' how likely is it that we do not')).toBe(-1)
  })

  it('counts the words behind a boundary that the stream has missed', () => {
    const s = toks('I can run off and do whatever pick your time sort set up that so if you double click')
    const i = locateBoundary(s, 'I can run off and do whatever. Yeah, pick your time.', " Yeah, like we have it so it's set up that, um, if you double click")
    expect(s[i].text).toBe(' time')
    expect(missedWords(s.slice(i + 1), " Yeah, like we have it so it's set up that, um, if you double click")).toBe(7)
    expect(missedWords(toks('so I have eight'), ' uh so I have eight')).toBe(1)
    expect(missedWords(toks('entirely different'), ' uh so I have eight')).toBe(0)
  })

  it('rejects a boundary that does not match the stream', () => {
    expect(locateBoundary(toks('completely different words here now'), 'All these are English words.', ' Lexical borrowing')).toBe(-1)
  })
})
