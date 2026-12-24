import { recommendTier, TIERS } from './catalog'
import type { TierId } from './types'

/** What a computer can offer at the moment a session starts. */
export interface Conditions {
  /** Tier picked by the user, or null for automatic. */
  chosen: TierId | null
  /** A finished recording: accuracy counts, and the translator can wait until recognition is done. */
  batch: boolean
  vramTotalMiB: number
  /** Free right now; other programs may hold a lot. 0 = unknown. */
  vramFreeMiB: number
  ramFreeMiB: number
  /** Tiers whose models are on disk. */
  installed: TierId[]
  /** Tiers that recently could not keep up on this computer. */
  slow: TierId[]
}

export interface Plan {
  tier: TierId
  /** Second recognition pass. */
  refine: boolean
  /** Live on a processor: room for a third model that settles doubts. */
  judge: boolean
  /** Translate after the lecture, so both big models are never in memory together. */
  translateLater: boolean
  /** Why this is less than the computer's usual level. */
  reason: 'low-vram' | 'low-memory' | 'was-slow' | null
}

/** Measured on the processor tier: 1.8 GB for recognition and 1.6 GB for translation, plus room for the system. */
export const CPU_RAM_MIB = 4200
/** The quick second-pass model takes another 0.35 GB. */
export const CPU_REFINE_RAM_MIB = 4600
/** The model that settles doubts, 1 GB more. */
export const CPU_JUDGE_RAM_MIB = 5800
/** The accurate one, for files, 1.5 GB. */
export const CPU_FILE_RAM_MIB = 6000

const ORDER: TierId[] = ['quality', 'balanced', 'light', 'cpu']

/**
 * Decide how to run a session. The size of the graphics card says little about
 * what is left of it while a game is open, and nothing about its speed, so free
 * memory and experience from earlier sessions count as well.
 */
export function planSession(c: Conditions): Plan {
  const usual = c.chosen ?? recommendTier(c.vramTotalMiB)
  const plan = (tier: TierId, refine: boolean, reason: Plan['reason']): Plan => {
    const short = (mib: number): boolean => !TIERS[tier].gpu && c.ramFreeMiB > 0 && c.ramFreeMiB < mib
    // Files need the accurate model but not the streaming one.
    if (c.batch) return { tier, refine: true, judge: false, translateLater: !refine || short(CPU_FILE_RAM_MIB), reason }
    const later = short(CPU_RAM_MIB)
    return { tier, refine: refine && !short(CPU_REFINE_RAM_MIB), judge: refine && !TIERS[tier].gpu && !short(CPU_JUDGE_RAM_MIB), translateLater: later, reason: later ? 'low-memory' : reason }
  }
  // A choice made by hand is respected.
  if (c.chosen || !TIERS[usual].gpu) return plan(usual, true, null)

  const fits = (mib: number): boolean => c.vramFreeMiB === 0 || c.vramFreeMiB >= mib
  let reason: Plan['reason'] = null
  for (const tier of ORDER.slice(ORDER.indexOf(usual))) {
    if (tier !== usual && !c.installed.includes(tier)) continue
    const { gpu, minVramMiB, leanVramMiB } = TIERS[tier]
    if (!gpu) return plan(tier, true, reason)
    const slow = c.slow.includes(tier)
    if (!slow && fits(minVramMiB)) return plan(tier, true, reason)
    // On a card that is simply small this is the normal way to run, not news.
    if (slow || c.vramTotalMiB >= minVramMiB) reason ??= slow ? 'was-slow' : 'low-vram'
    // Without the second pass a tier needs far less memory and computing time.
    if (fits(leanVramMiB)) return plan(tier, false, reason)
  }
  // Nothing smaller is installed. A crowded card is still faster than failing.
  return plan(usual, false, reason)
}
