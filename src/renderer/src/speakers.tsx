import { Check, UserRoundCheck, Users } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { likelyTeacher, severalLabel, speakerLabel, talkTime } from '../../shared/speakers'
import type { Role, Segment, Speaker } from '../../shared/types'
import { api, clock, useStore, useT } from './store'

const ROLES: Role[] = ['teacher', 'student', 'other']

/** Stable color per speaker number with clearly distinguishable neighbors. */
export const speakerColor = (speakers: Speaker[], id: number | undefined): string => {
  const no = speakers.find((s) => s.id === id)?.no
  return no ? `light-dark(oklch(0.52 0.14 ${(230 + (no - 1) * 137.5) % 360}), oklch(0.8 0.11 ${(230 + (no - 1) * 137.5) % 360}))` : 'var(--soft)'
}

/** Speaker name above a caption. Opens the editor. */
export function SpeakerTag({ s, speakers, onOpen }: { s: Segment; speakers: Speaker[]; onOpen?: (id: number, anchor: HTMLElement) => void }) {
  const lang = useStore((x) => x.settings.uiLang)
  if (s.spk === undefined) return null
  return (
    <button className="speaker" disabled={!s.spk || !onOpen} style={{ color: speakerColor(speakers, s.spk) }} onClick={(e) => onOpen?.(s.spk!, e.currentTarget)}>
      {speakerLabel(speakers, s.spk, lang)}
      {s.mixed && <small>{severalLabel(lang)}</small>}
    </button>
  )
}

/** Whether a caption requires a speaker name: only when the speaker changes. */
export const startsTurn = (s: Segment, before: Segment | undefined): boolean =>
  s.spk !== undefined && (before === undefined || before.spk !== s.spk || (s.mixed ?? false) !== (before.mixed ?? false))

/** Positions an open popover next to its trigger, inside the window. */
function placeAt(el: HTMLElement, anchor: HTMLElement): void {
  el.showPopover()
  const a = anchor.getBoundingClientRect()
  el.style.left = `${Math.min(a.left, innerWidth - el.offsetWidth - 12)}px`
  el.style.top = `${a.bottom + 6 + el.offsetHeight > innerHeight ? Math.max(8, a.top - el.offsetHeight - 6) : a.bottom + 6}px`
}

/** Speaker selection for a single caption. One shared list serves the whole transcript. */
export function SpeakerPicker({ anchor, speakers, value, onPick, onClose }: { anchor: HTMLElement; speakers: Speaker[]; value: number | undefined; onPick(id: number): void; onClose(): void }) {
  const t = useT()
  const lang = useStore((x) => x.settings.uiLang)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    placeAt(ref.current!, anchor)
    ;(ref.current!.querySelector<HTMLElement>('[aria-selected="true"]') ?? ref.current!.querySelector('button'))?.focus()
  }, [anchor])
  return (
    <div ref={ref} popover="auto" role="listbox" aria-label={t('whoSaid')} className="speaker-picker" onToggle={(e) => e.newState === 'closed' && onClose()}
      onKeyDown={(e) => {
        const next = e.key === 'ArrowDown' ? 'nextElementSibling' : e.key === 'ArrowUp' ? 'previousElementSibling' : null
        if (!next) return
        e.preventDefault()
        ;(document.activeElement?.[next] as HTMLElement | null)?.focus()
      }}>
      {speakers.map((s) => (
        <button key={s.id} role="option" aria-selected={s.id === value} onClick={() => { if (s.id !== value) onPick(s.id); ref.current?.hidePopover() }}>
          <i style={{ background: speakerColor(speakers, s.id) }} />{speakerLabel(speakers, s.id, lang)}
        </button>
      ))}
    </div>
  )
}

/** Editor for the name, role, merging and enrollment of a speaker. */
export function SpeakerEditor({ sessionId, id, speakers, segments, anchor, onClose, onChange }: {
  sessionId: string
  id: number
  speakers: Speaker[]
  segments: Segment[]
  anchor: HTMLElement
  onClose(): void
  /** A merge rewrites captions. */
  onChange?(): void
}) {
  const t = useT()
  const lang = useStore((x) => x.settings.uiLang)
  const speaker = speakers.find((s) => s.id === id)
  const ref = useRef<HTMLDivElement>(null)
  const [name, setName] = useState(speaker?.name ?? '')
  const [saved, setSaved] = useState(Boolean(speaker?.personId))
  useEffect(() => placeAt(ref.current!, anchor), [anchor])
  if (!speaker) return null
  const save = (p: Partial<Speaker>): Promise<unknown> => api.saveSpeaker(sessionId, { id, name: name.trim(), role: speaker.role, ...p })
  const others = speakers.filter((s) => s.id !== id)
  const remember = async (): Promise<void> => {
    await save({})
    setSaved((await api.enrolSpeaker(sessionId, id)) !== null)
  }
  return (
    <div ref={ref} popover="auto" className="speaker-editor" onToggle={(e) => e.newState === 'closed' && onClose()}>
      <input aria-label={t('name')} autoFocus placeholder={speakerLabel(speakers, id, lang)} value={name} maxLength={60}
        onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() !== speaker.name && void save({})}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save({}).then(() => ref.current?.hidePopover()) }} />
      <div className="roles" role="radiogroup" aria-label={t('role')}>
        {ROLES.map((r) => (
          <button key={r} role="radio" aria-checked={speaker.role === r} onClick={() => void save({ role: speaker.role === r ? null : r })}>{t(r)}</button>
        ))}
      </div>
      {likelyTeacher(speakers, segments) === id && <p className="hint">{t('likelyTeacher')}</p>}
      {others.length > 0 && (
        <select aria-label={t('mergeInto')} value="" onChange={(e) => void api.mergeSpeakers(sessionId, id, Number(e.target.value)).then(() => { onChange?.(); ref.current?.hidePopover() })}>
          <option value="" disabled>{t('mergeInto')}</option>
          {others.map((o) => <option key={o.id} value={o.id}>{speakerLabel(speakers, o.id, lang)}</option>)}
        </select>
      )}
      {speaker.hasSample && (
        <>
          <button className="btn" disabled={!name.trim() || saved} onClick={() => void remember()}>
            {saved ? <Check size={16} /> : <UserRoundCheck size={16} />} {t(saved ? 'remembered' : 'remember')}
          </button>
          <p className="hint">{t(name.trim() ? 'rememberHint' : 'rememberName')}</p>
        </>
      )}
    </div>
  )
}

/** Timeline of all speakers over the session. A click jumps to the position. */
export function SpeakerTimeline({ segments, speakers, durationMs, cursor, only, onOnly, onSeek, onOpen }: {
  segments: Segment[]
  speakers: Speaker[]
  durationMs: number
  /** Position marker, moved directly by the player. */
  cursor: RefObject<HTMLElement | null>
  only: number | null
  onOnly(id: number | null): void
  onSeek(ms: number): void
  onOpen(id: number, anchor: HTMLElement): void
}) {
  const t = useT()
  const lang = useStore((x) => x.settings.uiLang)
  const canvas = useRef<HTMLCanvasElement>(null)
  const theme = useStore((x) => x.settings.theme)
  const time = useMemo(() => talkTime(segments), [segments])
  const total = Math.max(1, durationMs)
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const draw = (): void => {
      c.width = c.clientWidth * devicePixelRatio
      c.height = c.clientHeight * devicePixelRatio
      const g = c.getContext('2d')!
      const probe = document.createElement('i')
      c.parentElement!.append(probe)
      for (const s of segments) {
        if (!s.spk) continue
        probe.style.color = speakerColor(speakers, s.spk)
        g.globalAlpha = only === null || only === s.spk ? 1 : 0.18
        g.fillStyle = getComputedStyle(probe).color
        g.fillRect((s.t0 / total) * c.width, 0, Math.max(devicePixelRatio, ((s.t1 - s.t0) / total) * c.width), c.height)
      }
      probe.remove()
    }
    draw()
    const o = new ResizeObserver(draw)
    o.observe(c)
    return () => o.disconnect()
  }, [segments, speakers, total, only, theme])
  if (!speakers.length) return null
  return (
    <div className="timeline">
      <div className="track" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(((e.clientX - r.left) / r.width) * total) }}>
        <canvas ref={canvas} role="img" aria-label={t('timeline')} />
        <i ref={cursor} style={{ left: 0 }} />
      </div>
      <div className="who">
        <Users size={15} aria-hidden />
        {speakers.map((s) => (
          <span key={s.id} className={only === s.id ? 'on' : ''}>
            <button aria-pressed={only === s.id} title={t('onlySpeaker')} onClick={() => onOnly(only === s.id ? null : s.id)}>
              <i style={{ background: speakerColor(speakers, s.id) }} />
              {speakerLabel(speakers, s.id, lang)}
              <small className="num">{clock(time.get(s.id) ?? 0)}</small>
            </button>
            <button className="link" onClick={(e) => onOpen(s.id, e.currentTarget)}>{t('edit')}</button>
          </span>
        ))}
      </div>
    </div>
  )
}
