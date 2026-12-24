import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { level, useStore } from './store'

/**
 * One clock for everything that moves with the voice. The graphics card also runs
 * the models, so these share 15 frames a second instead of following the display,
 * which may refresh 240 times.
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
  // Speech sits between about -50 and -15 dBFS.
  const goal = Math.min(1, Math.max(0, (20 * Math.log10(level.rms + 1e-6) + 55) / 40))
  voice += (goal - voice) * (goal > voice ? 0.6 : 0.22)
  const now = performance.now()
  voices.forEach((f) => f.current(voice, now))
}

/** Soft light behind the captions that swells with the speaker's voice. */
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

const cjk = /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/

/** Live text: every word (or Chinese character) that is new surfaces once; the rest stays still. */
export function Ink({ text }: { text: string }) {
  const parts = cjk.test(text) ? (text.match(/[\w'’.-]+\s*|[^\w]/gu) ?? []) : (text.match(/\S+\s*/g) ?? [])
  return <>{parts.map((p, i) => <span className="ink" key={`${i}${p.trim()}`}>{p}</span>)}</>
}

/** Cross-fades between two states of the page. `kind` picks the motion in the stylesheet. */
export function morph(kind: 'tab' | 'forward' | 'back', update: () => void): void {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update()
  document.documentElement.dataset.morph = kind
  document.startViewTransition(() => flushSync(update))
}
