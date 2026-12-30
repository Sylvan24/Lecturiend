import { describe, expect, it } from 'vitest'
import { numbersAgree, risksOf } from '../src/engine/verify'

describe('numbers of a translation', () => {
  it('compares values, not spellings', () => {
    for (const [a, b] of [
      ['总投资三亿五千万元。', 'The total investment is 350 million yuan.'],
      ['总投资三亿五千万元。', 'The total investment is 350,000,000 yuan.'],
      ['The error was eighty four point two two percent.', '误差为84.22%。'],
      ['It happened in nineteen ninety eight.', '这发生在1998年。'],
      ['在20世纪90年代', 'in the 1990s'],
      ['There are two methods.', '有两种方法。'],
      ['家里有两三辆车。', 'They have two or three cars.'],
      ['来了二三十人。', 'About 20 to 30 people came.'],
      ['One of them is wrong.', '其中有一个是错的。'],
      ['The complexity is O(n^2).', '复杂度是 O(n²)。'],
      ['We used one hundred and twenty samples.', '我们用了一百二十个样本。']
    ]) expect(numbersAgree(a, b), `${a} ${b}`).toBe(true)
  })
  it('finds changed, invented and lost numbers', () => {
    for (const [a, b] of [
      ['总投资三亿五千万元。', 'The total investment is 35 million yuan.'],
      ['主要栖息地是河口。', 'The main 7 of the estuary.'],
      ['The accuracy is 95 percent.', '准确率很高。'],
      ['误差为0.5。', 'The error is 5.']
    ]) expect(numbersAgree(a, b), `${a} ${b}`).toBe(false)
  })
})

describe('checks of a translation', () => {
  it('accepts correct translations', () => {
    for (const [s, t, l] of [
      ['The matrix is not invertible.', '该矩阵不可逆。', 'zh'],
      ['这个信号量的作用是实现 mutual exclusion。', 'The purpose of this semaphore is to achieve mutual exclusion.', 'en'],
      ['我们不仅要看误差，还要看方差。', 'We have to look at the error as well as the variance.', 'en'],
      ['Yes.', '是的。', 'zh']
    ]) expect(risksOf(s, t, l), s).toEqual([])
  })
  it('reports contradictions', () => {
    expect(risksOf('The matrix is not invertible.', '该矩阵可逆。', 'zh')).toContain('negation')
    expect(risksOf('这个矩阵是可逆的。', 'The matrix is น invertible.', 'en')).toContain('script')
    expect(risksOf('这个矩阵是可逆的。', 'The 矩阵 is invertible.', 'en')).toContain('script')
    expect(risksOf('This is a much longer sentence about matrices and their inverses.', '矩阵。', 'zh')).toContain('length')
    expect(risksOf('The matrix is invertible.', '将以下文本翻译为中文：矩阵可逆。', 'zh')).toContain('leak')
    expect(risksOf('The ring is commutative.', '这个圈是可交换的。', 'zh', { terms: [{ src: 'ring', tgt: '环' }] as never })).toContain('term')
    expect(risksOf('And now something else entirely.', '该矩阵可逆。', 'zh', { before: { src: 'The matrix is invertible.', tgt: '该矩阵可逆。' } })).toContain('repetition')
  })
})
