import { describe, expect, it } from 'vitest'
import { planSession, type Conditions } from '../src/shared/plan'

const base: Conditions = { chosen: null, batch: false, vramTotalMiB: 12000, vramFreeMiB: 11000, ramFreeMiB: 16000, installed: ['balanced', 'cpu'], slow: [] }
const run = (c: Partial<Conditions>): unknown[] => {
  const p = planSession({ ...base, ...c })
  return [p.tier, p.refine, p.translateLater, p.reason]
}

describe('session plan', () => {
  it('selects the full tier if the GPU memory is free', () => expect(run({})).toEqual(['balanced', true, false, null]))
  it('disables the second pass if other programs use GPU memory', () => expect(run({ vramFreeMiB: 6000 })).toEqual(['balanced', false, false, 'low-vram']))
  it('selects a smaller installed tier if memory is insufficient', () => {
    expect(run({ vramFreeMiB: 4000, installed: ['balanced', 'light'] })).toEqual(['light', false, false, 'low-vram'])
    expect(run({ vramFreeMiB: 1000 })).toEqual(['cpu', true, false, 'low-vram'])
  })
  it('keeps the tier if no smaller one is installed', () => expect(run({ vramFreeMiB: 1000, installed: ['balanced'] })).toEqual(['balanced', false, false, 'low-vram']))
  it('avoids a tier that was too slow', () => expect(run({ slow: ['balanced'] })).toEqual(['balanced', false, false, 'was-slow']))
  it('runs a 4 GB card without the second pass and without a notice', () =>
    expect(run({ vramTotalMiB: 4096, vramFreeMiB: 3700, installed: ['light'] })).toEqual(['light', false, false, null]))
  it('respects a manual choice', () => expect(run({ chosen: 'balanced', vramFreeMiB: 100, slow: ['balanced'] })).toEqual(['balanced', true, false, null]))
  it('defers translation if memory is insufficient', () => {
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 3000 })).toEqual(['cpu', false, true, 'low-memory'])
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 4400 })).toEqual(['cpu', false, false, null])
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 5000 })).toEqual(['cpu', true, false, null])
    expect(run({ batch: true, vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 5000 })).toEqual(['cpu', true, true, null])
    expect(run({ vramTotalMiB: 0, vramFreeMiB: 0 })).toEqual(['cpu', true, false, null])
  })
  it('uses a third model only on a processor with sufficient memory', () => {
    const judge = (c: Partial<Conditions>): boolean => planSession({ ...base, vramTotalMiB: 0, vramFreeMiB: 0, ...c }).judge
    expect([judge({}), judge({ ramFreeMiB: 5000 }), judge({ batch: true }), planSession(base).judge]).toEqual([true, false, false, false])
  })
  it('uses the accurate model for files and defers translation if memory is insufficient', () => {
    expect(run({ batch: true })).toEqual(['balanced', true, false, null])
    expect(run({ batch: true, vramFreeMiB: 5000 })).toEqual(['balanced', true, true, 'low-vram'])
    expect(run({ batch: true, vramTotalMiB: 0, vramFreeMiB: 0, ramFreeMiB: 3000 })).toEqual(['cpu', true, true, null])
  })
  it('keeps the default if free memory is unknown', () => expect(run({ vramFreeMiB: 0 })).toEqual(['balanced', true, false, null]))
})
