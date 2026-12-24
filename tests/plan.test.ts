import { describe, expect, it } from 'vitest'
import { planSession, type Conditions } from '../src/shared/plan'

const base: Conditions = { chosen: null, batch: false, vramTotalMiB: 12000, vramFreeMiB: 11000, ramFreeMiB: 16000, installed: ['balanced', 'cpu'], slow: [] }
const run = (c: Partial<Conditions>): unknown[] => {
  const p = planSession({ ...base, ...c })
  return [p.tier, p.refine, p.translateLater, p.reason]
}

describe('session plan', () => {
  it('uses the full tier when the card is free', () => expect(run({})).toEqual(['balanced', true, false, null]))
  it('drops the second pass when a game holds part of the memory', () => expect(run({ vramFreeMiB: 6000 })).toEqual(['balanced', false, false, 'low-vram']))
  it('takes a smaller installed tier when even that does not fit', () => {
    expect(run({ vramFreeMiB: 4000, installed: ['balanced', 'light'] })).toEqual(['light', false, false, 'low-vram'])
    expect(run({ vramFreeMiB: 1000 })).toEqual(['cpu', true, false, 'low-vram'])
  })
  it('runs what is there when nothing smaller is installed', () => expect(run({ vramFreeMiB: 1000, installed: ['balanced'] })).toEqual(['balanced', false, false, 'low-vram']))
  it('remembers that a tier was too slow', () => expect(run({ slow: ['balanced'] })).toEqual(['balanced', false, false, 'was-slow']))
  it('runs a 4 GB card without the second pass and without complaint', () =>
    expect(run({ vramTotalMiB: 4096, vramFreeMiB: 3700, installed: ['light'] })).toEqual(['light', false, false, null]))
  it('respects a manual choice', () => expect(run({ chosen: 'balanced', vramFreeMiB: 100, slow: ['balanced'] })).toEqual(['balanced', true, false, null]))
  it('translates afterwards when memory is short', () => {
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 3000 })).toEqual(['cpu', false, true, 'low-memory'])
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 4400 })).toEqual(['cpu', false, false, null])
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 5000 })).toEqual(['cpu', true, false, null])
    expect(run({ batch: true, vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 5000 })).toEqual(['cpu', true, true, null])
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0 })).toEqual(['cpu', true, false, null])
  })
  it('settles doubts with a third model only on a processor with enough memory', () => {
    const judge = (c: Partial<Conditions>): boolean => planSession({ ...base, vramTotalMiB: 0, vramFreeMiB: 0, ...c }).judge
    expect([judge({}), judge({ ramFreeMiB: 5000 }), judge({ batch: true }), planSession(base).judge]).toEqual([true, false, false, false])
  })
  it('always uses the accurate model for files and lets translation wait when memory is short', () => {
    expect(run({ batch: true })).toEqual(['balanced', true, false, null])
    expect(run({ batch: true, vramFreeMiB: 5000 })).toEqual(['balanced', true, true, 'low-vram'])
    expect(run({ batch: true, vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 3000 })).toEqual(['cpu', true, true, null])
  })
  it('does not guess when free memory is unknown', () => expect(run({ vramFreeMiB: 0 })).toEqual(['balanced', true, false, null]))
})
