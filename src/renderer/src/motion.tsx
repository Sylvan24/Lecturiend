import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { level, useStore } from './store'
import { follow, inkParts, type Inked } from './ink'

/**
 * Shared animation clock for all voice-driven motion, limited to 15 frames per second. The GPU also runs the models,
 * so animations must not follow the refresh rate of the display, which may be 240 Hz.
 */
export function useVoice(on: boolean, draw: (v: number, now: number) => void): void {
  const fn = useRef(draw)
  fn.current = draw
  const calm = useStore((s) => s.calm)
  useEffect(() => {
    if (!on || calm || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    voices.add(fn)
    if (voices.size === 1) timer = setInterval(tick, 66)
    return () => {
      voices.delete(fn)
      if (!voices.size) clearInterval(timer)
      fn.current(0, 0)
    }
  }, [on, calm])
}
const voices = new Set<{ current: (v: number, now: number) => void }>()
let timer: ReturnType<typeof setInterval> | undefined
let voice = 0
function tick(): void {
  if (document.hidden) return
  // Speech levels range from about -50 to -15 dBFS.
  const goal = Math.min(1, Math.max(0, (20 * Math.log10(level.rms + 1e-6) + 55) / 40))
  voice += (goal - voice) * (goal > voice ? 0.6 : 0.22)
  const now = performance.now()
  voices.forEach((f) => f.current(voice, now))
}

/** Ambient light behind the captions that follows the input level. */
export function VoiceLight() {
  const on = useStore((s) => s.engine === 'running')
  const ref = useRef<HTMLDivElement>(null)
  const slow = useRef(0)
  useVoice(on, (v) => {
    slow.current += (v - slow.current) * 0.15
    ref.current?.style.setProperty('--v', slow.current.toFixed(3))
  })
  return <div className={`voice-light${on ? ' on' : ''}`} ref={ref} aria-hidden><i /><i /></div>
}

/** Growing text in which only new and changed words (or Chinese characters) are animated. Text from `firm` on is tentative. */
export function Ink({ text, firm = text.length }: { text: string; firm?: number }) {
  const words = useRef<Inked[]>([])
  words.current = follow(words.current, [...inkParts(text.slice(0, firm)), ...inkParts(text.slice(firm))])
  let at = 0
  return <>{words.current.map(({ key, part }) => <span className={(at += part.length) > firm ? 'ink tentative' : 'ink'} key={key}>{part}</span>)}</>
}

/** Cross-fades between two states of the page. `kind` selects the animation in the stylesheet. */
export function morph(kind: 'tab' | 'forward' | 'back', update: () => void): void {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update()
  document.documentElement.dataset.morph = kind
  document.startViewTransition(() => flushSync(update))
}
