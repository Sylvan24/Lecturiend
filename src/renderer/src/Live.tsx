import { ArrowDown, ArrowLeftRight, Mic, MonitorSpeaker, Pause, PictureInPicture2, Play, Square } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LANGUAGES } from '../../shared/languages'
import type { AudioDevice, CaptionMode, Segment, Speaker } from '../../shared/types'
import { api, clock, getState, setSettings, useStore, useT } from './store'
import { Panel } from './glass'
import { Ink, useVoice, VoiceLight } from './motion'
import { SpeakerEditor, SpeakerTag, startsTurn } from './speakers'
import { Notice, Segmented } from './ui'

const Caption = memo(function Caption({ s, mode, langs, named, speakers, onSpeaker }: { s: Segment; mode: CaptionMode; langs: string; named: boolean; speakers: Speaker[]; onSpeaker(id: number, anchor: HTMLElement): void }) {
  const [src, tgt] = langs.split('>')
  return (
    <article className={`caption${s.done ? '' : ' draft'}`}>
      <time>{clock(s.t0)}</time>
      <div>
        {named && <SpeakerTag s={s} speakers={speakers} onOpen={onSpeaker} />}
        {(mode !== 'target' || !s.tgt) && <p className="src" lang={src}>{s.src}</p>}
        {mode !== 'source' && s.tgt && <p className="tgt" lang={tgt}>{s.tgt}</p>}
      </div>
    </article>
  )
})

/**
 * Limits the number of rendered captions: one costs about 250 KB in the browser, a full day about 1 GB. Older
 * captions are loaded when the user scrolls up and are removed in blocks.
 */
const BLOCK = 60

function LiveLine({ mode, langs }: { mode: CaptionMode; langs: string }) {
  const live = useStore((s) => s.live)
  if (!live) return null
  const translated = live.tgtStable || live.tgtTentative
  const [src, tgt] = langs.split('>')
  return (
    <article className="caption live" aria-live="off">
      <time>{clock(live.t0)}</time>
      <div>
        {(mode !== 'target' || !translated) && <p className="src" lang={src}><Ink text={live.src} /></p>}
        {mode !== 'source' && (
          <p className="tgt" lang={tgt}>
            <Ink text={live.tgtStable} />
            <span className="tentative"><Ink text={live.tgtTentative} /></span>
          </p>
        )}
      </div>
    </article>
  )
}

function Meter() {
  const ref = useRef<HTMLSpanElement>(null)
  // No level is received while paused; the last one must not appear as present input.
  const on = useStore((x) => x.engine === 'running' || x.engine === 'loading')
  // Five bars; the center bar follows the input level most closely.
  useVoice(on, (v, now) => {
    const bars = ref.current?.children ?? []
    for (let i = 0; i < bars.length; i++) {
      const wave = 0.72 + 0.28 * Math.sin(now / 95 + i * 1.7)
      ;(bars[i] as HTMLElement).style.transform = `scaleY(${(0.16 + 0.84 * v * wave * [0.5, 0.8, 1, 0.75, 0.45][i]).toFixed(3)})`
    }
  })
  return (
    <span className="meter" aria-hidden ref={ref}>
      <i /><i /><i /><i /><i />
    </span>
  )
}

export function LanguagePair({ disabled }: { disabled: boolean }) {
  const t = useT()
  const s = useStore((x) => x.settings)
  const name = (l: (typeof LANGUAGES)[number]): string => (s.uiLang === 'zh' ? l.zh : l.en)
  return (
    <div className="langs">
      <select aria-label={t('from')} disabled={disabled} value={s.srcLang} onChange={(e) => void setSettings({ srcLang: e.target.value })}>
        {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{name(l)}</option>)}
      </select>
      <button className="icon" title={t('swap')} aria-label={t('swap')} disabled={disabled} onClick={() => void setSettings({ srcLang: s.tgtLang, tgtLang: s.srcLang })}>
        <ArrowLeftRight size={16} />
      </button>
      <select aria-label={t('to')} disabled={disabled} value={s.tgtLang} onChange={(e) => void setSettings({ tgtLang: e.target.value })}>
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>{l.code === s.srcLang ? t('sameLang') : name(l)}</option>
        ))}
      </select>
    </div>
  )
}

export function SourcePicker() {
  const t = useT()
  const s = useStore((x) => x.settings)
  const [devices, setDevices] = useState<AudioDevice[]>([])
  const refresh = (): void => void api.devices().then(setDevices).catch(() => {})
  useEffect(refresh, [])
  const id = s.audioKind === 'mic' ? s.micId : s.loopbackId
  // While recording, the name of the default device is known.
  const active = useStore((x) => (x.input && !x.input.fallback ? x.input.device : ''))
  const standard = active && !id ? t('defaultDevice', { device: active }) : t('followDefault')
  const list = devices.filter((d) => d.kind === s.audioKind)
  return (
    <div className="source">
      <Segmented
        label={t('audio')}
        value={s.audioKind}
        onChange={(audioKind) => void setSettings({ audioKind })}
        options={[{ value: 'loopback', label: t('loopbackSource') }, { value: 'mic', label: t('micSource') }]}
      />
      <select
        aria-label={t('audio')}
        value={list.some((d) => d.id === id) ? id : ''}
        onFocus={refresh}
        onChange={(e) => void setSettings(s.audioKind === 'mic' ? { micId: e.target.value } : { loopbackId: e.target.value })}
      >
        <button><span>{list.find((d) => d.id === id)?.name ?? standard}</span></button>
        <option value="">{standard}</option>
        {list.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    </div>
  )
}

/** Recorded time. Only this element is rendered again while the time advances. */
function Clock() {
  const seconds = useStore((x) => Math.floor(x.elapsedMs / 1000))
  const speaking = useStore((x) => x.speech && x.capturing && x.engine === 'running')
  return <span className={`clock${speaking ? ' speaking' : ''}`}>{clock(seconds * 1000)}</span>
}

/** Condition of the audio input, or the progress of the transcript if the input is in order. */
function DeskStatus() {
  const t = useT()
  const engine = useStore((x) => x.engine)
  const sessionId = useStore((x) => x.sessionId)
  const capturing = useStore((x) => x.capturing)
  const input = useStore((x) => x.input)
  const restored = useStore((x) => x.restored)
  const stats = useStore((x) => x.stats)
  const pos = useStore((x) => x.backlog)
  if (!sessionId) return null
  const active = engine === 'running' || engine === 'paused'
  const device = input?.device ?? ''
  const [text, alert] =
    engine === 'stopping' ? [t('catchingUp', { t: clock(pos) }), false]
    : engine === 'paused' ? ['', false]
    : !capturing ? [t('reconnecting'), true]
    : input?.fallback ? [t('usingFallback', { device }), true]
    : input?.quality === 'silent' ? [t('inputSilent'), true]
    : input?.quality === 'clipping' ? [t('inputClipping'), true]
    : restored ? [t('deviceRestored', { device }), false]
    : engine === 'loading' ? [t('loading'), false]
    : active && pos > 6000 ? [t('catchingUp', { t: clock(pos) }), false]
    : active && stats && stats.finalLatencyMs > 0 ? [stats.queue > 2 ? t('behind', { n: stats.queue }) : `${t('lag')} ${(stats.finalLatencyMs / 1000).toFixed(1)} s`, false]
    : ['', false]
  const lost = input && input.lostMs >= 1000 ? t('lostSound', { t: clock(input.lostMs) }) : ''
  const all = [text, lost].filter(Boolean).join(t('comma'))
  return all ? <span className={`stat${alert ? ' alert' : ''}`} role="status" title={all}>{all}</span> : null
}

export function LiveView({ openSettings }: { openSettings(): void }) {
  const t = useT()
  const s = useStore((x) => x.settings)
  const engine = useStore((x) => x.engine)
  const segments = useStore((x) => x.segments)
  const speakers = useStore((x) => x.speakers)
  const sessionId = useStore((x) => x.sessionId)
  const live = useStore((x) => x.live)
  const overlay = useStore((x) => x.overlay)
  const capturing = useStore((x) => x.capturing)
  const box = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(true)
  const [older, setOlder] = useState(0)
  const first = Math.max(0, (Math.floor(segments.length / BLOCK) - 1 - older) * BLOCK)
  const [editing, setEditing] = useState<{ id: number; anchor: HTMLElement } | null>(null)
  const openSpeaker = useCallback((id: number, anchor: HTMLElement) => setEditing({ id, anchor }), [])
  const langs = `${s.srcLang}>${s.tgtLang}`
  const active = engine === 'running' || engine === 'paused'
  const busy = engine === 'loading' || engine === 'stopping'

  // Scroll smoothly to the newest line when a caption grows.
  const gliding = useRef(0)
  const last = useRef({ top: 0, height: 0 })
  useLayoutEffect(() => {
    const b = box.current
    if (!follow || !b || gliding.current) return
    const step = (): void => {
      const left = b.scrollHeight - b.clientHeight - b.scrollTop
      if (left < 1 || document.hidden || getState().calm) {
        b.scrollTop = b.scrollHeight
        gliding.current = 0
        return
      }
      b.scrollTop += Math.max(1, left > 1200 ? left : left * 0.16)
      gliding.current = requestAnimationFrame(step)
    }
    gliding.current = requestAnimationFrame(step)
  }, [segments, live, follow, s.fontSize, s.captionMode])
  useEffect(() => {
    if (follow) setOlder(0)
    else {
      cancelAnimationFrame(gliding.current)
      gliding.current = 0
    }
  }, [follow])
  useEffect(() => () => cancelAnimationFrame(gliding.current), [])

  const start = (): void => {
    setFollow(true)
    const date = new Date().toLocaleString(s.uiLang === 'zh' ? 'zh-CN' : 'en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    void api.startSession(t('sessionTitle', { date }))
  }

  return (
    <section className="live">
      <VoiceLight />
      <Panel className="toolbar" role="toolbar">
        <LanguagePair disabled={active || busy} />
        <Segmented
          label={t('live')}
          value={s.captionMode}
          onChange={(captionMode) => void setSettings({ captionMode })}
          options={[{ value: 'both', label: t('both') }, { value: 'target', label: t('target') }, { value: 'source', label: t('source') }]}
        />
        <div className="textsize" role="group" aria-label={t('textSize')}>
          <button aria-label="A-" disabled={s.fontSize <= 14} onClick={() => void setSettings({ fontSize: s.fontSize - 2 })}><small>A</small></button>
          <button aria-label="A+" disabled={s.fontSize >= 44} onClick={() => void setSettings({ fontSize: s.fontSize + 2 })}>A</button>
        </div>
      </Panel>

      <div
        className="board"
        ref={box}
        style={{ '--cap': `${s.fontSize}px` } as React.CSSProperties}
        onScroll={(e) => {
          const b = e.currentTarget
          const near = b.scrollHeight - b.scrollTop - b.clientHeight < 60
          if (near) setFollow(true)
          else if (b.scrollTop < 600 && first > 0 && !follow) setOlder((n) => n + 1)
          // Upward movement without removed content above indicates scrolling by the user.
          else if (b.scrollTop < last.current.top - 2 && b.scrollHeight >= last.current.height) setFollow(false)
          last.current = { top: b.scrollTop, height: b.scrollHeight }
        }}
      >
        {segments.length === 0 && !live ? (
          <div className="empty">
            <h1>{busy ? t(engine === 'loading' ? 'loading' : 'stopping') : active ? '…' : t('emptyTitle')}</h1>
            {engine === 'loading' && sessionId && <p>{t('alreadyRecording')}</p>}
            <p>{t(s.audioKind === 'mic' ? 'emptyMic' : 'emptyLoopback')}</p>
            <p>{t('emptyOffline')}</p>
          </div>
        ) : (
          <div className={`captions mode-${s.captionMode}`}>
            {segments.slice(first).map((x, i) => <Caption key={x.id} s={x} mode={s.captionMode} langs={langs} named={startsTurn(x, segments[first + i - 1])} speakers={speakers} onSpeaker={openSpeaker} />)}
            <LiveLine mode={s.captionMode} langs={langs} />
          </div>
        )}
      </div>
      {!follow && (
        <button className="jump" onClick={() => setFollow(true)}>
          <ArrowDown size={16} /> {t('jumpLatest')}
        </button>
      )}

      {sessionId && !capturing && engine !== 'paused' && engine !== 'stopping' && <div className="notice late" role="alert"><span>{t('noSound')}</span></div>}
      <Notice openSettings={openSettings} />

      {editing && sessionId && <SpeakerEditor key={editing.id} sessionId={sessionId} {...editing} speakers={speakers} segments={segments} onClose={() => setEditing(null)} />}

      <Panel className="desk">
        <SourcePicker />
        <div className="transport">
          {sessionId && (active || busy) ? (
            <>
              <Clock />
              <Meter />
              <button className="btn" disabled={engine === 'stopping'} onClick={() => void (engine === 'paused' ? api.resumeSession() : api.pauseSession())}>
                {engine === 'paused' ? <Play size={16} /> : <Pause size={16} />}
                {t(engine === 'paused' ? 'resume' : 'pause')}
              </button>
              {engine === 'stopping' ? (
                <button className="btn" title={t('laterHint')} onClick={() => void api.deferSession()}>{t('later')}</button>
              ) : (
                <button className="btn stop" onClick={() => void api.stopSession()}><Square size={14} fill="currentColor" /> {t('stop')}</button>
              )}
            </>
          ) : (
            <button className="btn primary" disabled={busy} onClick={start}>
              {s.audioKind === 'mic' ? <Mic size={18} /> : <MonitorSpeaker size={18} />}
              {t(busy ? 'loading' : 'start')}
            </button>
          )}
        </div>
        <div className="desk-end">
          <DeskStatus />
          <button className={`btn${overlay ? ' on' : ''}`} onClick={() => void api.toggleOverlay()}>
            <PictureInPicture2 size={16} /> {t(overlay ? 'overlayHide' : 'overlayShow')}
          </button>
        </div>
      </Panel>
    </section>
  )
}
