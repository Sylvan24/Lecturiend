import { LANGUAGES } from '../shared/languages'
import type { Settings } from '../shared/types'

const oneOf = <V extends string>(v: unknown, all: readonly V[], other: V): V => (all.includes(v as V) ? (v as V) : other)
const flag = (v: unknown, other: boolean): boolean => (typeof v === 'boolean' ? v : other)
const text = (v: unknown, other: string): string => (typeof v === 'string' && v.length < 2000 ? v : other)
const between = (v: unknown, lo: number, hi: number, other: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : other)

/** Validates settings from disk or from a renderer. Invalid values are replaced by those of `base`. */
export function cleanSettings(raw: unknown, base: Settings): Settings {
  const s = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Settings>
  const o = (typeof s.overlay === 'object' && s.overlay !== null ? s.overlay : {}) as Partial<Settings['overlay']>
  const codes = LANGUAGES.map((l) => l.code)
  const b = o.bounds
  const place = b && [b.x, b.y, b.width, b.height].every((n) => Number.isFinite(n) && Math.abs(n) < 100_000) && b.width > 0 && b.height > 0
  return {
    uiLang: oneOf(s.uiLang, ['zh', 'en'], base.uiLang),
    theme: oneOf(s.theme, ['system', 'light', 'dark'], base.theme),
    glass: flag(s.glass, base.glass),
    dataDir: text(s.dataDir, '') || base.dataDir,
    audioKind: oneOf(s.audioKind, ['mic', 'loopback'], base.audioKind),
    micId: text(s.micId, base.micId),
    loopbackId: text(s.loopbackId, base.loopbackId),
    srcLang: oneOf(s.srcLang, codes, base.srcLang),
    tgtLang: oneOf(s.tgtLang, codes, base.tgtLang),
    tier: oneOf(s.tier, ['auto', 'quality', 'balanced', 'light', 'cpu'], base.tier),
    recordAudio: flag(s.recordAudio, base.recordAudio),
    speakers: flag(s.speakers, base.speakers),
    captionMode: oneOf(s.captionMode, ['both', 'target', 'source'], base.captionMode),
    fontSize: between(s.fontSize, 14, 44, base.fontSize),
    overlay: {
      mode: oneOf(o.mode, ['both', 'target', 'source'], base.overlay.mode),
      fontSize: between(o.fontSize, 16, 64, base.overlay.fontSize),
      opacity: between(o.opacity, 0, 1, base.overlay.opacity),
      lines: Math.round(between(o.lines, 1, 4, base.overlay.lines)),
      clickThrough: flag(o.clickThrough, base.overlay.clickThrough),
      textColor: typeof o.textColor === 'string' && /^#[0-9a-f]{6}$/i.test(o.textColor) ? o.textColor : base.overlay.textColor,
      bounds: place ? { x: b.x, y: b.y, width: b.width, height: b.height } : b === null ? null : base.overlay.bounds
    },
    useMirror: flag(s.useMirror, base.useMirror),
    onboarded: flag(s.onboarded, base.onboarded),
    power: flag(s.power, base.power),
    // Named "engineChecks" before version 0.3.0.
    updateChecks: flag(s.updateChecks ?? (raw as { engineChecks?: boolean } | null)?.engineChecks, base.updateChecks),
    appDownloads: flag(s.appDownloads, base.appDownloads),
    engineDownloads: flag(s.engineDownloads, base.engineDownloads),
    slowUntil: Object.fromEntries(
      Object.entries(typeof s.slowUntil === 'object' && s.slowUntil !== null ? s.slowUntil : base.slowUntil).filter(([, v]) => typeof v === 'number')
    )
  }
}
