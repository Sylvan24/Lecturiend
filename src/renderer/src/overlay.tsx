import { X } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Ink } from './motion'
import { speakerLabel } from '../../shared/speakers'
import { speakerColor } from './speakers'
import { api, initStore, useStore, useT } from './store'
import './style.css'

function Overlay() {
  const t = useT()
  const o = useStore((s) => s.settings.overlay)
  const srcLang = useStore((s) => s.settings.srcLang)
  const tgtLang = useStore((s) => s.settings.tgtLang)
  const segments = useStore((s) => s.segments)
  const live = useStore((s) => s.live)
  const speakers = useStore((s) => s.speakers)
  const lang = useStore((s) => s.settings.uiLang)
  const deaf = useStore((s) => s.sessionId !== null && !s.capturing && (s.engine === 'running' || s.engine === 'loading'))
  const box = useRef<HTMLDivElement>(null)
  const items = [
    ...segments.slice(-o.lines - 1).map((s) => ({ id: s.id, src: s.src, tgt: s.tgt, rest: '', live: false, spk: s.spk })),
    ...(live ? [{ id: live.id, src: live.src, tgt: live.tgtStable, rest: live.tgtTentative, live: true, spk: undefined }] : [])
  ].slice(-o.lines)
  useLayoutEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight, behavior: 'smooth' })
  }, [segments, live, o, deaf])
  return (
    <div className="overlay" style={{ '--bg': o.opacity, '--size': `${o.fontSize}px`, color: o.textColor } as React.CSSProperties}>
      <button className="icon" aria-label={t('overlayHide')} title={t('overlayHide')} onClick={() => void api.toggleOverlay(false)}><X size={16} /></button>
      <div className="lines" ref={box}>
        {items.length === 0 && !deaf && <p className="tgt">{t('overlayWaiting')}</p>}
        {items.map((x) => (
          <div key={x.id}>
            {speakers.length > 1 && !!x.spk && <b style={{ color: speakerColor(speakers, x.spk), colorScheme: 'dark' }}>{speakerLabel(speakers, x.spk, lang)}</b>}
            {(o.mode !== 'target' || !(x.tgt || x.rest)) && <p className="src" lang={srcLang}>{x.live ? <Ink text={x.src} /> : x.src}</p>}
            {o.mode !== 'source' && <p className="tgt" lang={tgtLang}>{x.live ? <Ink text={x.tgt} /> : x.tgt}<span className="tentative"><Ink text={x.rest} /></span></p>}
          </div>
        ))}
        {deaf && <p className="src">{t('noSound')}</p>}
      </div>
    </div>
  )
}

void initStore().then(() => createRoot(document.getElementById('root')!).render(<Overlay />))
