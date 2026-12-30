import { describe, expect, it } from 'vitest'
import { numberTerms } from '../src/engine/numbers'

const en = (s: string): string[] => numberTerms(s, 'en').map((t) => t.tgt)
const zh = (s: string): string[] => numberTerms(s, 'zh').map((t) => t.tgt)

describe('large numbers', () => {
  it.each([
    ['大约有三亿五千万人', '350 million'], ['一千七百五十亿个参数', '175 billion'], ['两千三百万', '23 million'], ['十二万人', '120,000'], ['四十五万', '450,000'],
    ['一百二十万', '1.2 million'], ['一亿两千万', '120 million'], ['七十亿', '7 billion'], ['三千亿', '300 billion'], ['两万五', '25,000'], ['两万五千人', '25,000'],
    ['一万两千零三十', '12,030'], ['五点六亿', '560 million'], ['3.5亿', '350 million'], ['1200万吨', '12 million'], ['2.4万亿美元', '2.4 trillion'],
    ['1750亿', '175 billion'], ['三万零五十', '30,050'], ['一亿二', '120 million'], ['1亿2000万', '120 million'], ['十四亿一千一百七十八万', '1,411,780,000']
  ])('%s', (text, expected) => expect(en(text)).toEqual([expected]))

  it.each([
    ['作业三月十四号截止', 'March 14'], ['十二月三十一日', 'December 31'], ['2026年11月2日', 'November 2'], ['十月二十号', 'October 20']
  ])('%s', (text, expected) => expect(en(text)).toEqual([expected]))
  it.each(['三月份', '三个月', '十三月五号', '二月四十号', '三月十四'])('does not treat %s as a date', (text) => expect(en(text)).toEqual([]))

  it.each(['千万不要返回指针', '万一失败了', '概率不到万分之一', '一万分之三', '几千万人', '数亿年', '好几万', '几十万', '第三章', '三千五百', '第一万次', '百万富翁', '2024年', '上万人'])(
    'does not touch %s', (text) => expect(en(text)).toEqual([])
  )

  it.each([
    ['350 million people', '3.5亿'], ['175 billion parameters', '1750亿'], ['1,750 billion dollars', '1.75万亿'], ['2.4 trillion', '2.4万亿'], ['23 million', '2300万'],
    ['1.2 million', '120万'], ['36 thousand', '3.6万'], ['a 7-billion parameter model', '70亿']
  ])('%s', (text, expected) => expect(zh(text)).toEqual([expected]))

  it.each(['millions of people', '5 thousand steps', 'in 2024', 'a million', '12.5 percent'])('leaves %s to the model', (text) => expect(zh(text)).toEqual([]))

  it('finds several numbers and lists each once', () => {
    expect(en('去年是一千二百万吨，今年只有八百万吨，不是一千二百万吨')).toEqual(['12 million', '8 million'])
  })
})

describe('small decimals', () => {
  it('are written with digits', () => {
    expect(en('每升溶液里有零点零五摩尔盐酸。')).toEqual(['0.05'])
    expect(en('显著性水平是零点零零一。')).toEqual(['0.001'])
  })
  it('are not confused with times of day', () => {
    expect(en('零点零五分到站。')).toEqual([])
    expect(en('大约三点零五。')).toEqual([])
  })
})
