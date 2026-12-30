import { expect, it } from 'vitest'
import { follow, inkParts } from '../src/renderer/src/ink'

it('keeps every character of live text', () => {
  for (const s of ['Junior high school from primary', ' school—I', 'two  spaces ', '初中从 primary school，到', ' 然后', '', ' ']) expect(inkParts(s).join('')).toBe(s)
})

/** Texts that are drawn again when the display changes from one text to the other. */
const drawn = (a: string, b: string): string[] => {
  const before = follow([], inkParts(a))
  const known = new Set(before.map((x) => x.key))
  return follow(before, inkParts(b)).filter((x) => !known.has(x.key)).map((x) => x.part.trim())
}
it('draws only changed words again', () => {
  expect(drawn('而且借词与语码转换有时', '而且，借词与语码转换有时会')).toEqual(['，', '会'])
  expect(drawn('the red nodes on the', 'the right nodes on the person')).toEqual(['right', 'person'])
  expect(drawn('one two three', 'two three')).toEqual([])
  expect(drawn('this recog', 'this recognition is')).toEqual(['is'])
  expect(drawn('', 'one two')).toEqual(['one', 'two'])
})
it('never uses a key twice', () => {
  let words = follow([], inkParts('a b a b a'))
  for (const s of ['b a b a a b', 'a a a', 'the a the b', 'then a the b b']) {
    words = follow(words, inkParts(s))
    expect(new Set(words.map((x) => x.key)).size).toBe(words.length)
    expect(words.map((x) => x.part).join('')).toBe(s)
  }
})
