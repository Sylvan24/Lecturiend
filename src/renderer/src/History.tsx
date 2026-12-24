import { ArrowLeft, Download, FileAudio, History, Pause, PenLine, Play, RefreshCw, Search, Trash2, UserRound } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CaptionMode, ExportFormat, Segment, SessionInfo, Speaker } from '../../shared/types'
import { api, clock, useStore, useT } from './store'
import { morph } from './motion'
import { speakerLabel } from '../../shared/speakers'
import { SpeakerEditor, SpeakerTag, SpeakerTimeline, startsTurn } from './speakers'
import { LanguagePair } from './Live'
import { Confirm, Notice, Segmented } from './ui'

function mark(text: string, q: string): ReactNode {
  const w = q.trim().toLowerCase()
  if (!w) return text
  const out: ReactNode[] = []
  const low = text.toLowerCase()
  let from = 0
  for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, from)) {
    out.push(text.slice(from, i), <mark key={i}>{text.slice(i, i + w.length)}</mark>)
    from = i + w.length
  }
  return out.length ? [...out, text.slice(from)] : text
}

export function HistoryView({ openSettings }: { openSettings(): void }) {
  const [open, setOpen] = useState<SessionInfo | null>(null)
  const [query, setQuery] = useState('')
  return open ? <Transcript info={open} query={query} openSettings={openSettings} back={() => morph('back', () => setOpen(null))} /> : <SessionList query={query} setQuery={setQuery} openSettings={openSettings} open={(s) => morph('forward', () => setOpen(s))} />
}

function SessionList({ query, setQuery, openSettings, open }: { query: string; setQuery(q: string): void; openSettings(): void; open(s: SessionInfo): void }) {
  const t = useT()
  const lang = useStore((s) => s.settings.uiLang)
  const current = useStore((s) => s.sessionId)
  const completion = useStore((s) => s.completion)
  const jobs = completion ? [completion.id, completion.reading, ...completion.queue].join() : ''
  const [over, setOver] = useState(false)
  const [list, setList] = useState<SessionInfo[] | null>(null)
  useEffect(() => {
    const h = setTimeout(() => void api.sessions(query).then(setList), query ? 180 : 0)
    return () => clearTimeout(h)
  }, [query, current, jobs])
  const status = (s: SessionInfo): string | null => {
    if ((!s.incomplete && s.redoMs === null) || s.id === current) return null
    if (completion?.queue.includes(s.id)) return t('waiting')
    if (completion?.id !== s.id) return t(s.incomplete ? 'incomplete' : 'redoPaused')
    const p = Math.round((completion.posMs / Math.max(1, completion.endMs)) * 100)
    return t(completion.reading ? 'readingFile' : completion.redo ? 'redoing' : 'transcribing', { p })
  }
  return (
    <section
      className={`page${over ? ' dropping' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const paths = [...e.dataTransfer.files].map((f) => api.pathOf(f)).filter(Boolean)
        if (paths.length) void api.importMedia(paths)
      }}
    >
      <h1>{t('history')}</h1>
      <Notice openSettings={openSettings} />
      <div className="import">
        <button className="btn primary" onClick={() => void api.importMedia(null)}><FileAudio size={17} /> {t('importMedia')}</button>
        <LanguagePair disabled={false} />
        <p className="hint">{t('importMediaHint')}</p>
      </div>
      <label className="search">
        <Search size={16} />
        <input type="search" placeholder={t('search')} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {list && list.length === 0 && <p className="hint">{query ? t('noMatch', { q: query }) : t('noHistory')}</p>}
      <ul className="sessions">
        {list?.map((s) => (
          <li key={s.id}>
            <button onClick={() => open(s)}>
              <strong>{s.title}{status(s) && <em className={completion?.id === s.id || completion?.queue.includes(s.id) ? 'going' : ''}>{status(s)}</em>}</strong>
              <span>{new Date(s.startedAt).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short' })}</span>
              <span className="num">{clock(s.durationMs)}</span>
              <span className="num">{t('captionsN', { n: s.segmentCount })}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Editable({ value, onSave, className, query }: { value: string; onSave(v: string): void; className: string; query: string }) {
  const [edit, setEdit] = useState(false)
  if (!edit) {
    return (
      <p className={className} tabIndex={0} onDoubleClick={() => setEdit(true)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), setEdit(true))}>
        {mark(value, query)}
      </p>
    )
  }
  const done = (v: string): void => {
    setEdit(false)
    if (v.trim() !== value) onSave(v.trim())
  }
  return (
    <textarea
      className={className}
      autoFocus
      defaultValue={value}
      ref={(el) => { if (el) { el.style.height = '0'; el.style.height = `${el.scrollHeight}px` } }}
      onBlur={(e) => done(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter' && !e.shiftKey) e.currentTarget.blur()
        if (e.key === 'Escape') setEdit(false)
      }}
    />
  )
}

function Transcript({ info: opened, query, openSettings, back }: { info: SessionInfo; query: string; openSettings(): void; back(): void }) {
  const t = useT()
  const lang = useStore((s) => s.settings.uiLang)
  const current = useStore((s) => s.sessionId)
  const [info, setInfo] = useState(opened)
  const completion = useStore((s) => s.completion)
  const [speakers, setSpeakers] = useState<Speaker[]>([])
  const [only, setOnly] = useState<number | null>(null)
  const [editing, setEditing] = useState<{ id: number; anchor: HTMLElement } | null>(null)
  const [title, setTitle] = useState(info.title)
  const [segs, setSegs] = useState<Segment[]>([])
  const [mode, setMode] = useState<CaptionMode>('both')
  const [find, setFind] = useState(query)
  const [now, setNow] = useState(-1)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const [confirm, setConfirm] = useState<'delete' | 'redo' | null>(null)
  const [menu, setMenu] = useState(false)
  const [failed, setFailed] = useState(false)
  const [exported, setExported] = useState<string | null>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const load = (): void => {
    void api.segments(info.id).then(setSegs)
    void api.speakers(info.id).then(setSpeakers)
  }
  const mine = completion?.id === info.id
  const queued = completion?.queue.includes(info.id) ?? false
  useEffect(load, [info.id, mine])
  useEffect(() => api.on('speakers', (x) => x.id === info.id && setSpeakers(x.speakers)), [info.id])
  const refresh = (): void => void api.sessions('').then((all) => setInfo((i) => all.find((x) => x.id === i.id) ?? i))
  useEffect(refresh, [mine, queued])
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase()
    return segs.filter((s) => (only === null || s.spk === only) && (!q || s.src.toLowerCase().includes(q) || s.tgt.toLowerCase().includes(q)))
  }, [segs, find, only])

  const save = (id: number, change: Partial<Pick<Segment, 'src' | 'tgt' | 'spk'>>): void => {
    setSegs((all) => all.map((x) => (x.id === id ? { ...x, ...change } : x)))
    void api.editSegment(info.id, id, change).then(setSegs)
  }
  const seek = (ms: number): void => {
    if (!audio.current) return
    audio.current.currentTime = ms / 1000
    void audio.current.play()
  }
  const tick = (): void => {
    const ms = (audio.current?.currentTime ?? 0) * 1000
    setPos(ms)
    const s = segs.findLast((x) => x.t0 <= ms + 50)
    if (s && s.id !== now) {
      setNow(s.id)
      list.current?.querySelector(`[data-id="${s.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }
  const doExport = async (f: ExportFormat): Promise<void> => {
    setMenu(false)
    setFailed(false)
    try {
      setExported(await api.exportSession(info.id, f, mode))
    } catch {
      setExported(null)
      setFailed(true)
    }
  }

  return (
    <section className="page transcript">
      <header>
        <button className="icon" aria-label={t('back')} title={t('back')} onClick={back}><ArrowLeft size={18} /></button>
        <input className="title" aria-label={t('name')} value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && void api.renameSession(info.id, title.trim())} />
        <div className="menu-wrap" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setMenu(false)}>
          <button className="btn" aria-expanded={menu} onClick={() => setMenu(!menu)}><Download size={16} /> {t('export')}</button>
          {menu && (
            <div className="menu">
              {(['srt', 'vtt', 'docx', 'txt', 'md', 'csv', 'json'] as const).map((f) => (
                <button key={f} onClick={() => void doExport(f)}>{{ srt: 'SRT', vtt: 'WebVTT', docx: 'Word', txt: 'TXT', md: 'Markdown', csv: 'CSV', json: 'JSON' }[f]}</button>
              ))}
            </div>
          )}
        </div>
        {info.hasPrevious && !mine && <button className="icon" aria-label={t('swapPrevious')} title={t('swapPrevious')} onClick={() => void api.swapPrevious(info.id).then(load)}><History size={17} /></button>}
        {!info.incomplete && info.hasAudio && info.redoMs === null && !queued && <button className="icon" aria-label={t('redo')} title={t('redo')} onClick={() => setConfirm('redo')}><RefreshCw size={17} /></button>}
        {info.id !== current && !mine && <button className="icon" aria-label={t('delete')} title={t('delete')} onClick={() => setConfirm('delete')}><Trash2 size={17} /></button>}
      </header>
      <div className="tools">
        <label className="search"><Search size={16} /><input type="search" placeholder={t('find')} value={find} onChange={(e) => setFind(e.target.value)} /></label>
        <Segmented<CaptionMode> label={t('live')} value={mode} onChange={setMode} options={[{ value: 'both', label: t('both') }, { value: 'target', label: t('target') }, { value: 'source', label: t('source') }]} />
        <span className="hint">{t('editHint')}</span>
      </div>
      <Notice openSettings={openSettings} />
      {failed && <p className="warn" role="alert">{t('exportFailed')}</p>}
      {exported && (
        <div className="notice" role="status">
          <span>{t('exported')}</span>
          <button className="btn small" onClick={() => void api.revealFile(exported)}>{t('showFile')}</button>
          <button className="btn small" onClick={() => setExported(null)}>{t('close')}</button>
        </div>
      )}
      {info.incomplete && info.id !== current && (
        <div className="notice" role="status">
          <span>{mine ? t(completion.reading ? 'readingFile' : 'transcribing', { p: Math.round((completion.posMs / Math.max(1, completion.endMs)) * 100) }) : queued ? t('waiting') : !info.durationMs ? t('notRead') : t('incompleteHint', { t: clock(info.durationMs - Math.max(info.processedMs, segs.at(-1)?.t1 ?? 0)) })}</span>
          {mine
            ? <button className="btn small" onClick={() => void api.deferSession()}>{t('pause')}</button>
            : <button className="btn small" disabled={current !== null || queued} onClick={() => void api.completeSession(info.id)}>{t('completeNow')}</button>}
        </div>
      )}
      {!info.incomplete && (info.redoMs !== null || mine || queued) && (
        <div className="notice" role="status">
          <span>{mine ? t('redoing', { p: Math.round((completion.posMs / Math.max(1, completion.endMs)) * 100) }) : queued ? t('waiting') : t('redoPausedHint', { p: Math.min(99, Math.round(((info.redoMs ?? 0) / Math.max(1, info.durationMs)) * 100)) })}</span>
          {mine
            ? <button className="btn small" onClick={() => void api.deferSession()}>{t('pause')}</button>
            : <>
                <button className="btn small" disabled={current !== null || queued} onClick={() => void api.redoSession(info.id)}>{t('goOn')}</button>
                <button className="btn small" onClick={() => void api.cancelRedo(info.id).then(refresh)}>{t('giveUp')}</button>
              </>}
        </div>
      )}
      <SpeakerTimeline segments={segs} speakers={speakers} durationMs={info.durationMs} posMs={pos} only={only} onOnly={setOnly} onSeek={seek} onOpen={(id, anchor) => setEditing({ id, anchor })} />
      {editing && <SpeakerEditor key={editing.id} sessionId={info.id} {...editing} speakers={speakers} segments={segs} onClose={() => setEditing(null)} onChange={load} />}
      <div className="scroll captions" ref={list}>
        {shown.map((s, i) => (
          <article key={s.id} data-id={s.id} className={`caption${s.id === now && playing ? ' now' : ''}`}>
            <div className="margin">
              <button className="stamp" disabled={!info.hasAudio} onClick={() => seek(s.t0)}>{clock(s.t0)}</button>
              {s.edited ? <PenLine size={13} aria-label={t('editedMark')}><title>{t('editedMark')}</title></PenLine> : null}
              {speakers.length > 1 && s.spk !== undefined && (
                <label className="who" title={t('whoSaid')}>
                  <UserRound size={14} />
                  <select aria-label={t('whoSaid')} value={s.spk || ''} onChange={(e) => save(s.id, { spk: Number(e.target.value) })}>
                    {!s.spk && <option value="" disabled>{speakerLabel(speakers, 0, lang)}</option>}
                    {speakers.map((x) => <option key={x.id} value={x.id}>{speakerLabel(speakers, x.id, lang)}</option>)}
                  </select>
                </label>
              )}
            </div>
            <div>
              {startsTurn(s, shown[i - 1]) && <SpeakerTag s={s} speakers={speakers} onOpen={(id, anchor) => setEditing({ id, anchor })} />}
              {mode !== 'target' && <Editable className="src" query={find} value={s.src} onSave={(src) => save(s.id, { src })} />}
              {mode !== 'source' && (s.tgt || info.srcLang !== info.tgtLang) && <Editable className="tgt" query={find} value={s.tgt} onSave={(tgt) => save(s.id, { tgt })} />}
            </div>
          </article>
        ))}
      </div>
      {info.hasAudio ? (
        <div className="player">
          <audio ref={audio} src={`recording://local/${info.id}`} preload="metadata" onTimeUpdate={tick} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
          <button className="icon" aria-label={t(playing ? 'pauseAudio' : 'play')} onClick={() => void (playing ? audio.current?.pause() : audio.current?.play())}>
            {playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <span className="num">{clock(pos)}</span>
          <input type="range" aria-label={t('play')} min={0} max={Math.max(1, info.durationMs)} value={pos} onChange={(e) => { if (audio.current) audio.current.currentTime = Number(e.target.value) / 1000 }} />
          <span className="num">{clock(info.durationMs)}</span>
        </div>
      ) : <p className="hint player">{t('noAudio')}</p>}
      {confirm === 'redo' && (
        <Confirm harmless text={t('redoConfirm')} action={t('redo')} onNo={() => setConfirm(null)} onYes={() => { setConfirm(null); void api.redoSession(info.id).then(refresh) }} />
      )}
      {confirm === 'delete' && (
        <Confirm text={t('deleteConfirm', { name: title })} action={t('delete')} onNo={() => setConfirm(null)} onYes={() => void api.deleteSession(info.id).then(back)} />
      )}
    </section>
  )
}
