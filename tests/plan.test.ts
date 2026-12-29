import { describe, expect, it } from 'vitest'
import { conditionsOf, planSession, type Conditions, type Measured, type Plan } from '../src/shared/plan'
import type { TierId } from '../src/shared/types'

const base: Conditions = { chosen: null, batch: false, vramTotalMiB: 12000, vramFreeMiB: 11000, ramFreeMiB: 16000, extraMiB: 0, installed: ['balanced', 'cpu'], slow: [] }
const show = (p: Plan): unknown[] => [p.tier, p.refine, p.translateLater, p.reason]
const run = (c: Partial<Conditions>): unknown[] => show(planSession({ ...base, ...c }))
const cpu = { vramTotalMiB: 0, vramFreeMiB: null }

describe('session plan', () => {
  it('selects the full tier if the GPU memory is free', () => expect(run({})).toEqual(['balanced', true, false, null]))
  it('disables the second pass if other programs use GPU memory', () => expect(run({ vramFreeMiB: 4500 })).toEqual(['balanced', false, false, 'low-vram']))
  it('selects a smaller installed tier if memory is insufficient', () => {
    expect(run({ vramFreeMiB: 4400, installed: ['balanced', 'light'] })).toEqual(['light', true, false, 'low-vram'])
    expect(run({ vramFreeMiB: 3000, installed: ['balanced', 'light'] })).toEqual(['balanced', false, false, 'low-vram'])
    expect(run({ vramFreeMiB: 1000 })).toEqual(['cpu', true, false, 'low-vram'])
  })
  it('keeps the tier if no smaller one is installed', () => expect(run({ vramFreeMiB: 1000, installed: ['balanced'] })).toEqual(['balanced', false, false, 'low-vram']))
  it('avoids a tier that was too slow', () => expect(run({ slow: ['balanced'] })).toEqual(['balanced', false, false, 'was-slow']))
  it('moves only the streaming model to the processor if a card is slightly too small', () => {
    const at = (vramFreeMiB: number, more: Partial<Conditions> = {}): Plan => planSession({ ...base, vramTotalMiB: 4096, vramFreeMiB, installed: ['light'], ...more })
    expect(at(3700)).toMatchObject({ tier: 'light', refine: true, streamOnProcessor: true, reason: null })
    expect(at(3200)).toMatchObject({ tier: 'light', refine: false, streamOnProcessor: false })
    expect(at(3700, { slow: ['light'] })).toMatchObject({ refine: false, streamOnProcessor: false })
    expect(planSession(base).streamOnProcessor).toBe(false)
    expect(at(5700, { vramTotalMiB: 8192, batch: true, installed: ['balanced'] })).toMatchObject({ streamOnProcessor: false, translateLater: true })
  })
  it('respects a manual choice', () => expect(run({ chosen: 'balanced', vramFreeMiB: 100, slow: ['balanced'] })).toEqual(['balanced', true, false, null]))
  it('defers translation if memory is insufficient', () => {
    expect(run({ ...cpu, ramFreeMiB: 3000 })).toEqual(['cpu', false, true, 'low-memory'])
    expect(run({ ...cpu, ramFreeMiB: 4400 })).toEqual(['cpu', false, false, null])
    expect(run({ ...cpu, ramFreeMiB: 5000 })).toEqual(['cpu', true, false, null])
    expect(run({ ...cpu, batch: true, ramFreeMiB: 5000 })).toEqual(['cpu', true, true, null])
    expect(run(cpu)).toEqual(['cpu', true, false, null])
  })
  it('uses a third model only on a processor with sufficient memory', () => {
    const judge = (c: Partial<Conditions>): boolean => planSession({ ...base, ...cpu, ...c }).judge
    expect([judge({}), judge({ ramFreeMiB: 5000 }), judge({ batch: true }), planSession(base).judge]).toEqual([true, false, false, false])
  })
  it('uses the accurate model for files and defers translation if memory is insufficient', () => {
    expect(run({ batch: true })).toEqual(['balanced', true, false, null])
    expect(run({ batch: true, vramFreeMiB: 5000 })).toEqual(['balanced', true, true, 'low-vram'])
    expect(run({ ...cpu, batch: true, ramFreeMiB: 3000 })).toEqual(['cpu', true, true, null])
  })
})

/** Same path as a real session: raw measurements, language and settings in, plan out. */
describe('session plan from raw measurements', () => {
  const GB = 1024 ** 3
  const MB = 1024 ** 2
  const from = (m: Partial<Measured>, lang = 'en', o: { batch?: boolean; chosen?: TierId; installed?: TierId[] } = {}): Plan =>
    planSession(conditionsOf({ card: null, ramFreeBytes: 16 * GB, ...m }, lang, { chosen: o.chosen ?? null, batch: o.batch ?? false, installed: o.installed ?? ['balanced', 'light', 'cpu'], slow: [] }))
  const card = (gb: number, freeMiB: number | null): Measured['card'] => ({ totalBytes: gb * GB, freeMiB })

  it('keeps the graphics card if its free memory is unknown', () => {
    for (const lang of ['en', 'zh']) for (const batch of [false, true]) expect(show(from({ card: card(12, null) }, lang, { batch }))).toEqual(['balanced', true, false, null])
    // Invalid measurements count as unknown as well.
    for (const bad of [NaN, -1, Infinity]) expect(from({ card: card(12, bad) }).tier).toBe('balanced')
  })
  it('does not assume that a card with unknown free memory is empty', () => {
    expect(show(from({ card: card(6, null) }))).toEqual(['light', true, false, null])
    expect(from({ card: card(4, null) })).toMatchObject({ tier: 'light', refine: true, streamOnProcessor: true, reason: null })
    expect(show(from({ card: card(4, null) }, 'zh', { batch: true }))).toEqual(['light', true, true, null])
  })
  it('treats exhausted memory as exhausted', () => {
    expect(show(from({ card: card(12, 0) }))).toEqual(['cpu', true, false, 'low-vram'])
    expect(show(from({ card: card(12, 500) }, 'zh'))).toEqual(['cpu', true, false, 'low-vram'])
  })
  it('keeps the selected tier regardless of the measurement', () => {
    for (const free of [null, 0, 500, 11000]) expect(from({ card: card(12, free) }, 'zh', { chosen: 'balanced' }).tier).toBe('balanced')
  })
  it('reserves memory for the larger Chinese model only where it is used', () => {
    expect(from({ card: card(12, 5700) }, 'en').streamOnProcessor).toBe(false)
    expect(from({ card: card(12, 5800) }, 'zh').streamOnProcessor).toBe(true)
    expect(show(from({ card: card(12, 5700) }, 'zh', { installed: ['balanced'] }))).toEqual(['balanced', false, false, 'low-vram'])
    // Without the second pass, both languages use the same models.
    expect(show(from({ card: card(4, 3500) }, 'zh'))).toEqual(['light', false, false, null])
  })
  it('never enables more models with less memory', () => {
    const level = (p: Plan): number => (p.recordOnly ? 0 : 1) + Number(p.refine) + Number(p.judge) + Number(!p.translateLater)
    for (const lang of ['en', 'zh']) for (const batch of [false, true]) {
      let last = 0
      for (let free = 0; free <= 8000; free += 50) {
        const now = level(from({ ramFreeBytes: free * MB }, lang, { batch }))
        expect(now, `${lang} ${batch} ${free} MiB`).toBeGreaterThanOrEqual(last)
        last = now
      }
    }
  })
  it('protects the recording if memory is almost exhausted', () => {
    for (const free of [0, 300, 500, 600, 700]) expect(from({ ramFreeBytes: free * MB }, 'zh')).toMatchObject({ tier: 'cpu', recordOnly: true, refine: false, judge: false, translateLater: true, reason: 'record-first' })
    expect(from({ ramFreeBytes: 2000 * MB }, 'zh')).toMatchObject({ recordOnly: false, refine: false, translateLater: true, reason: 'low-memory' })
    expect(from({ ramFreeBytes: 500 * MB }, 'en', { chosen: 'cpu' }).recordOnly).toBe(true)
  })
  it('uses the regular configuration if free memory is unknown', () => expect(show(from({ ramFreeBytes: NaN }))).toEqual(['cpu', true, false, null]))
})
