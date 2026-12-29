import { recommendTier, TIERS } from './catalog'
import type { TierId } from './types'

/** Resources of the computer at the start of a session. */
export interface Conditions {
  /** Tier selected by the user, or null for automatic selection. */
  chosen: TierId | null
  /** Finished recording: accuracy has priority, and translation can follow recognition. */
  batch: boolean
  /** Memory of the dedicated graphics card, or 0 without one. */
  vramTotalMiB: number
  /** Currently free memory, considering other programs. Null if it could not be determined; 0 means exhausted. */
  vramFreeMiB: number | null
  ramFreeMiB: number | null
  /** Additional memory of the larger second-pass model for the spoken language. */
  extraMiB: number
  /** Tiers whose models are installed. */
  installed: TierId[]
  /** Tiers that recently could not keep up on this computer. */
  slow: TierId[]
}

export interface Plan {
  tier: TierId
  /** Second recognition pass. */
  refine: boolean
  /** The streaming model runs on the processor to leave room for the second pass on the graphics card. */
  streamOnProcessor: boolean
  /** Live on a processor: sufficient memory for a third model that resolves disagreements. */
  judge: boolean
  /** Translate after the lecture, so that both large models are never in memory together. */
  translateLater: boolean
  /** Not even live recognition fits into memory: only record, and transcribe once memory is available. */
  recordOnly: boolean
  /** Reason for a lower level than usual on this computer. */
  reason: 'low-vram' | 'low-memory' | 'record-first' | 'was-slow' | null
}

/** Measured on the CPU tier: 1.8 GB for recognition and 1.6 GB for translation, plus a reserve for the system. */
export const CPU_RAM_MIB = 4200
/** The fast second-pass model requires an additional 0.35 GB. */
export const CPU_REFINE_RAM_MIB = 4600
/** The model that resolves disagreements requires 1 GB more. */
export const CPU_JUDGE_RAM_MIB = 5800
/** The accurate model for files requires 1.5 GB. */
export const CPU_FILE_RAM_MIB = 6000

/**
 * Half of what live recognition alone requires. Below this value Windows would page the models continuously, which
 * also endangers the recording.
 */
export const CPU_RECORD_RAM_MIB = 900
/** Memory assumed to be in use on a graphics card whose free memory is unknown. */
export const VRAM_ASSUMED_USED_MIB = 1024

/** Memory of the streaming model on a graphics card. It keeps up with speech on a processor as well, unlike the larger models. */
export const VRAM_STREAM_MIB = 750

const ORDER: TierId[] = ['quality', 'balanced', 'light', 'cpu']

/**
 * Determines how a session is executed.
 *
 * The total memory of a graphics card indicates neither how much is currently available nor how fast the card is.
 * Free memory and the results of earlier sessions are therefore considered as well.
 */
export function planSession(c: Conditions): Plan {
  const usual = c.chosen ?? recommendTier(c.vramTotalMiB)
  // A measured value never becomes "unknown", however little memory is left.
  const ram = c.ramFreeMiB === null ? null : Math.max(0, c.ramFreeMiB - c.extraMiB)
  const plan = (tier: TierId, refine: boolean, reason: Plan['reason']): Plan => {
    const short = (mib: number): boolean => !TIERS[tier].gpu && ram !== null && ram < mib
    // Files require the accurate model but not the streaming one.
    if (c.batch) return { tier, refine: true, streamOnProcessor: false, judge: false, translateLater: !refine || short(CPU_FILE_RAM_MIB), recordOnly: false, reason }
    const later = short(CPU_RAM_MIB)
    const recordOnly = short(CPU_RECORD_RAM_MIB)
    return {
      tier,
      refine: refine && !short(CPU_REFINE_RAM_MIB),
      streamOnProcessor: false,
      judge: refine && !TIERS[tier].gpu && !short(CPU_JUDGE_RAM_MIB),
      translateLater: later,
      recordOnly,
      reason: recordOnly ? 'record-first' : later ? 'low-memory' : reason
    }
  }
  // An explicit selection by the user is never changed.
  if (c.chosen || !TIERS[usual].gpu) return plan(usual, true, null)

  const known = c.vramFreeMiB !== null
  // Without a measurement, neither an empty nor a full card is assumed: the tier recommended for this card is kept, and
  // the second pass runs only if it fits beside a typical desktop.
  const free = c.vramFreeMiB ?? Math.max(TIERS[usual].leanVramMiB, c.vramTotalMiB - VRAM_ASSUMED_USED_MIB)
  let reason: Plan['reason'] = null
  let lean: TierId | null = null
  for (const tier of ORDER.slice(ORDER.indexOf(usual))) {
    if (tier !== usual && !c.installed.includes(tier)) continue
    const { gpu, liveVramMiB, fileVramMiB, leanVramMiB } = TIERS[tier]
    if (!gpu) return lean ? plan(lean, false, reason) : plan(tier, true, reason)
    const slow = c.slow.includes(tier)
    const needed = (c.batch ? fileVramMiB : liveVramMiB) + c.extraMiB
    if (!slow && free >= needed) return plan(tier, true, reason)
    if (!slow && !c.batch && free >= needed - VRAM_STREAM_MIB) return { ...plan(tier, true, reason), streamOnProcessor: true }
    // This is the regular mode for small cards and is not reported.
    if (slow || c.vramTotalMiB >= needed) reason ??= slow ? 'was-slow' : known ? 'low-vram' : null
    // Without the second pass, a tier requires considerably less memory and computing time, but a smaller tier with it is more
    // accurate. Files always use it, but translate afterwards.
    if (free >= leanVramMiB + (c.batch ? c.extraMiB : 0) || (!known && tier === usual)) lean ??= tier
  }
  if (lean) return plan(lean, false, reason)
  // No smaller tier is installed. A card with little free memory is still preferable to failing.
  return plan(usual, false, reason)
}

/** Raw measurements of the computer. */
export interface Measured {
  /** Dedicated graphics card, or null without one. */
  card: { totalBytes: number; freeMiB: number | null } | null
  ramFreeBytes: number
}

/** The second-pass models for Chinese are larger than those for English. */
export const ZH_EXTRA_MIB = 900

const MIB = 1048576
const measured = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/** Converts raw measurements into planning conditions. Invalid values become unknown, never "exhausted" or "plentiful". */
export function conditionsOf(m: Measured, srcLang: string, rest: Pick<Conditions, 'chosen' | 'batch' | 'installed' | 'slow'>): Conditions {
  const ram = measured(m.ramFreeBytes)
  return {
    ...rest,
    vramTotalMiB: m.card ? m.card.totalBytes / MIB : 0,
    vramFreeMiB: m.card ? measured(m.card.freeMiB) : null,
    ramFreeMiB: ram === null ? null : ram / MIB,
    extraMiB: srcLang === 'zh' ? ZH_EXTRA_MIB : 0
  }
}
