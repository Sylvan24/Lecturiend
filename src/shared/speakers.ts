import type { Segment, Speaker, UiLang } from './types'

const WORDS = {
  zh: { teacher: '老师', student: '学生', other: '其他人', speaker: '说话人', unclear: '不确定', several: '多人' },
  en: { teacher: 'Teacher', student: 'Student', other: 'Other', speaker: 'Speaker', unclear: 'Unclear', several: 'Several people' }
} as const

/** Display name of a speaker: the assigned name, otherwise role or number. */
export function speakerLabel(speakers: Speaker[], id: number | undefined, lang: UiLang): string {
  if (id === undefined) return ''
  const w = WORDS[lang]
  const s = speakers.find((x) => x.id === id)
  if (!id || !s) return w.unclear
  if (s.name) return s.name
  if (s.role && speakers.filter((x) => x.role === s.role && !x.name).length === 1) return w[s.role]
  return `${s.role ? w[s.role] : w.speaker} ${s.no}`
}

export const severalLabel = (lang: UiLang): string => WORDS[lang].several

/** Speaking time per speaker in milliseconds. */
export function talkTime(segments: Segment[]): Map<number, number> {
  const m = new Map<number, number>()
  for (const s of segments) if (s.spk) m.set(s.spk, (m.get(s.spk) ?? 0) + Math.max(0, s.t1 - s.t0))
  return m
}

/**
 * Identifies the probable teacher as the person who speaks most of the time. The result is only a suggestion that the
 * user has to confirm.
 */
export function likelyTeacher(speakers: Speaker[], segments: Segment[]): number | null {
  if (speakers.some((s) => s.role === 'teacher')) return null
  const time = talkTime(segments)
  const total = [...time.values()].reduce((a, b) => a + b, 0)
  const [first] = [...time].sort((a, b) => b[1] - a[1])
  return first && total > 120_000 && first[1] > total * 0.6 ? first[0] : null
}
