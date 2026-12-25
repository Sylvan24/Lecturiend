import { recommendTier, TIERS } from './catalog'
import type { TierId } from './types'

/** Resources of the computer at the start of a session. */
export interface Conditions {
  /** Tier selected by the user, or null for automatic selection. */
  chosen: TierId | null
  /** Finished recording: accuracy has priority, and translation can follow recognition. */
  batch: boolean
  vramTotalMiB: number
  /** Currently free memory, considering other programs. 0 = unknown. */
  vramFreeMiB: number
  ramFreeMiB: number
  /** Tiers whose models are installed. */
  installed: TierId[]
  /** Tiers that recently could not keep up on this computer. */
  slow: TierId[]
}

export interface Plan {
  tier: TierId
  /** Second recognition pass. */
  refine: boolean
  /** Live on a processor: sufficient memory for a third model that resolves disagreements. */
  judge: boolean
  /** Translate after the lecture, so that both large models are never in memory together. */
  translateLater: boolean
  /** Reason for a lower level than usual on this computer. */
  reason: 'low-vram' | 'low-memory' | 'was-slow' | null
}

/** Measured on the CPU tier: 1.8 GB for recognition and 1.6 GB for translation, plus a reserve for the system. */
export const CPU_RAM_MIB = 4200
/** The fast second-pass model requires an additional 0.35 GB. */
export const CPU_REFINE_RAM_MIB = 4600
/** The model that resolves disagreements requires 1 GB more. */
export const CPU_JUDGE_RAM_MIB = 5800
/** The accurate model for files requires 1.5 GB. */
export const CPU_FILE_RAM_MIB = 6000

const ORDER: TierId[] = ['quality', 'balanced', 'light', 'cpu']

/**
 * Determines how a session is executed.
 *
 * The total memory of a graphics card indicates neither how much is currently available nor how fast the card is.
 * Free memory and the results of earlier sessions are therefore considered as well.
 */
export function planSession(c: Conditions): Plan {
  const usual = c.chosen ?? recommendTier(c.vramTotalMiB)
  const plan = (tier: TierId, refine: boolean, reason: Plan['reason']): Plan => {
    const short = (mib: number): boolean => !TIERS[tier].gpu && c.ramFreeMiB > 0 && c.ramFreeMiB < mib
    // Files require the accurate model but not the streaming one.
    if (c.batch) return { tier, refine: true, judge: false, translateLater: !refine || short(CPU_FILE_RAM_MIB), reason }
    const later = short(CPU_RAM_MIB)
    return { tier, refine: refine && !short(CPU_REFINE_RAM_MIB), judge: refine && !TIERS[tier].gpu && !short(CPU_JUDGE_RAM_MIB), translateLater: later, reason: later ? 'low-memory' : reason }
  }
  // An explicit selection by the user is never changed.
  if (c.chosen || !TIERS[usual].gpu) return plan(usual, true, null)

  const fits = (mib: number): boolean => c.vramFreeMiB === 0 || c.vramFreeMiB >= mib
  let reason: Plan['reason'] = null
  for (const tier of ORDER.slice(ORDER.indexOf(usual))) {
    if (tier !== usual && !c.installed.includes(tier)) continue
    const { gpu, minVramMiB, leanVramMiB } = TIERS[tier]
    if (!gpu) return plan(tier, true, reason)
    const slow = c.slow.includes(tier)
    if (!slow && fits(minVramMiB)) return plan(tier, true, reason)
    // This is the regular mode for small cards and is not reported.
    if (slow || c.vramTotalMiB >= minVramMiB) reason ??= slow ? 'was-slow' : 'low-vram'
    // Without the second pass, a tier requires considerably less memory and computing time.
    if (fits(leanVramMiB)) return plan(tier, false, reason)
  }
  // No smaller tier is installed. A card with little free memory is still preferable to failing.
  return plan(usual, false, reason)
}
