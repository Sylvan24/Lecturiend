import { expect, it } from 'vitest'
import { inkParts } from '../src/renderer/src/ink'

it('keeps every character of live text', () => {
  for (const s of ['Junior high school from primary', ' school—I', 'two  spaces ', '初中从 primary school，到', ' 然后', '', ' ']) expect(inkParts(s).join('')).toBe(s)
})
