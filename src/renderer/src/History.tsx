import { ArrowLeft, Download, FileAudio, History, Pause, PenLine, Play, RefreshCw, Search, Trash2, Undo2, UserRound } from 'lucide-react'
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { CaptionMode, ExportFormat, Gap, Segment, SessionInfo, Speaker } from '../../shared/types'
import { api, clock, useStore, useT } from './store'
import { morph } from './motion'
import { SpeakerEditor, SpeakerPicker, SpeakerTag, SpeakerTimeline, startsTurn } from './speakers'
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

function Editable({ value, onSave, className, lang, query }: { value: string; onSave(v: string): void; className: string; lang: string; query: string }) {
  const [edit, setEdit] = useState(false)
  if (!edit) {
    return (
      <p className={className} lang={lang} tabIndex={0} onDoubleClick={() => setEdit(true)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), setEdit(true))}>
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
      lang={lang}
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

interface Actions {
  seek(ms: number): void
  save(s: Segment, change: Partial<Pick<Segment, 'src' | 'tgt' | 'spk'>>): void
  editSpeaker(id: number, anchor: HTMLElement): void
  pickSpeaker(s: Segment, anchor: HTMLElement): void
}

interface LineProps {
  mode: CaptionMode
  query: string
  speakers: Speaker[]
  hasAudio: boolean
  srcLang: string
  tgtLang: string
  act: RefObject<Actions>
}

const Line = memo(function Line({ s, named, current, mode, query, speakers, hasAudio, srcLang, tgtLang, act }: LineProps & { s: Segment; named: boolean; current: boolean }) {
  const t = useT()
  return (
    <article data-id={s.id} className={`caption${current ? ' now' : ''}`}>
      <div className="margin">
        <button className="stamp" disabled={!hasAudio} onClick={() => act.current.seek(s.t0)}>{clock(s.t0)}</button>
        {s.edited ? <PenLine size={13} aria-label={t('editedMark')}><title>{t('editedMark')}</title></PenLine> : null}
        {speakers.length > 1 && s.spk !== undefined && (
          <button className="whose" title={t('whoSaid')} aria-label={t('whoSaid')} aria-haspopup="listbox" onClick={(e) => act.current.pickSpeaker(s, e.currentTarget)}><UserRound size={14} /></button>
        )}
      </div>
      <div>
        {named && <SpeakerTag s={s} speakers={speakers} onOpen={(id, anchor) => act.current.editSpeaker(id, anchor)} />}
        {mode !== 'target' && <Editable className="src" lang={srcLang} query={query} value={s.src} onSave={(src) => act.current.save(s, { src })} />}
        {mode !== 'source' && (s.tgt || srcLang !== tgtLang) && <Editable className="tgt" lang={tgtLang} query={query} value={s.tgt} onSave={(tgt) => act.current.save(s, { tgt })} />}
      </div>
    </article>
  )
})

/**
 * Virtualized block of captions. Blocks outside the visible area are rendered empty, because a long lecture contains
 * thousands of captions that would each occupy memory in the page.
 */
const BLOCK = 40

const Block = memo(function Block({ items, before, now, open, ...rest }: LineProps & { items: Segment[]; before: Segment | undefined; now: number; open: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(open)
  const height = useRef(items.length * 84)
  useEffect(() => {
    const el = ref.current!
    const o = new IntersectionObserver((all) => {
      const { isIntersecting, boundingClientRect } = all.at(-1)!
      // Never replace text that is being edited.
      if (!isIntersecting && el.contains(document.activeElement)) return
      if (!isIntersecting && boundingClientRect.height) height.current = boundingClientRect.height
      setNear(isIntersecting)
    }, { root: el.parentElement, rootMargin: '1500px 0px' })
    o.observe(el)
    return () => o.disconnect()
  }, [])
  return (
    <div ref={ref} style={near ? undefined : { height: height.current }}>
      {near && items.map((s, i) => <Line key={s.id} s={s} named={startsTurn(s, i ? items[i - 1] : before)} current={s.id === now} {...rest} />)}
    </div>
  )
})

/** Keeps the playback position in local state, so that playback does not re-render the transcript four times per second. */
function Player({ id, durationMs, audio, onTick, onJump, onPlaying }: { id: string; durationMs: number; audio: RefObject<HTMLAudioElement | null>; onTick(ms: number): void; onJump(): void; onPlaying(on: boolean): void }) {
  const t = useT()
  const [pos, setPos] = useState(0)
  const [playing, setPlaying] = useState(false)
  const turn = (on: boolean): void => {
    setPlaying(on)
    onPlaying(on)
  }
  const tick = (): void => {
    const ms = (audio.current?.currentTime ?? 0) * 1000
    setPos(ms)
    onTick(ms)
  }
  return (
    <div className="player">
      <audio ref={audio} src={`recording://local/${id}`} preload="metadata" onTimeUpdate={tick} onPlay={() => turn(true)} onPause={() => turn(false)} />
      <button className="icon" aria-label={t(playing ? 'pauseAudio' : 'play')} title={t(playing ? 'pauseAudio' : 'play')} onClick={() => void (playing ? audio.current?.pause() : audio.current?.play())}>
        {playing ? <Pause size={18} /> : <Play size={18} />}
      </button>
      <span className="num">{clock(pos)}</span>
      <input type="range" aria-label={t('position')} aria-valuetext={clock(pos)} min={0} max={Math.max(1, durationMs)} value={pos} onChange={(e) => { if (audio.current) { onJump(); audio.current.currentTime = Number(e.target.value) / 1000 } }} />
      <span className="num">{clock(durationMs)}</span>
    </div>
  )
}

function Transcript({ info: opened, query, openSettings, back }: { info: SessionInfo; query: string; openSettings(): void; back(): void }) {
  const t = useT()
  const current = useStore((s) => s.sessionId)
  const [info, setInfo] = useState(opened)
  const completion = useStore((s) => s.completion)
  const [speakers, setSpeakers] = useState<Speaker[]>([])
  const [only, setOnly] = useState<number | null>(null)
  const [editing, setEditing] = useState<{ id: number; anchor: HTMLElement } | null>(null)
  const [picking, setPicking] = useState<{ s: Segment; anchor: HTMLElement } | null>(null)
  const [title, setTitle] = useState(info.title)
  const [segs, setSegs] = useState<Segment[]>([])
  const [mode, setMode] = useState<CaptionMode>('both')
  const [find, setFind] = useState(query)
  const [now, setNow] = useState(-1)
  const [playing, setPlaying] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'redo' | 'original' | null>(null)
  const [menu, setMenu] = useState(false)
  const [failed, setFailed] = useState(false)
  const [exported, setExported] = useState<string | null>(null)
  /** User edit that could not be saved. It is displayed so that the text is not lost. */
  const [lost, setLost] = useState<string | null>(null)
  const [gaps, setGaps] = useState<Gap[]>([])
  const audio = useRef<HTMLAudioElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const cursor = useRef<HTMLElement>(null)
  /** The user selected a new position; scroll there even if the previous caption was out of view. */
  const jumped = useRef(false)

  const load = (): void => {
    void api.segments(info.id).then(setSegs)
    void api.speakers(info.id).then(setSpeakers)
    void api.gaps(info.id).then(setGaps)
  }
  const mine = completion?.id === info.id
  const queued = completion?.queue.includes(info.id) ?? false
  useEffect(load, [info.id, mine])
  useEffect(() => api.on('speakers', (x) => x.id === info.id && setSpeakers(x.speakers)), [info.id])
  const refresh = (): void => void api.sessions('').then((all) => setInfo((i) => all.find((x) => x.id === i.id) ?? i))
  useEffect(refresh, [mine, queued])
  const sought = useDeferredValue(find)
  const shown = useMemo(() => {
    const q = sought.trim().toLowerCase()
    return segs.filter((s) => (only === null || s.spk === only) && (!q || s.src.toLowerCase().includes(q) || s.tgt.toLowerCase().includes(q)))
  }, [segs, sought, only])
  const blocks = useMemo(() => {
    const out: { items: Segment[]; before: Segment | undefined }[] = []
    for (let i = 0; i < shown.length; i += BLOCK) out.push({ items: shown.slice(i, i + BLOCK), before: shown[i - 1] })
    return out
  }, [shown])

  const save = ({ id, t0 }: Segment, change: Partial<Pick<Segment, 'src' | 'tgt' | 'spk'>>): void => {
    setSegs((all) => all.map((x) => (x.id === id ? { ...x, ...change } : x)))
    void api.editSegment(info.id, id, change, { t0 }).then(
      (now) => {
        if (now) return setSegs((all) => all.map((x) => (x.id === id ? now : x)))
        setLost(change.src ?? change.tgt ?? '')
        load()
      },
      () => {
        setLost(change.src ?? change.tgt ?? '')
        load()
      }
    )
  }
  const seek = (ms: number): void => {
    if (!audio.current) return
    jumped.current = true
    audio.current.currentTime = ms / 1000
    void audio.current.play()
  }
  const lineOf = (id: number): Element | null | undefined => list.current?.querySelector(`[data-id="${id}"]`)
  const inSight = (id: number): boolean => {
    const r = lineOf(id)?.getBoundingClientRect()
    const b = list.current?.getBoundingClientRect()
    return Boolean(r && b && r.bottom > b.top && r.top < b.bottom)
  }
  const reveal = (id: number): void => {
    const line = lineOf(id)
    if (line) return line.scrollIntoView({ block: 'center', behavior: 'smooth' })
    // The block is not rendered yet; scrolling to it triggers rendering.
    const i = shown.findIndex((x) => x.id === id)
    const block = list.current?.children[Math.floor(i / BLOCK)]
    if (i < 0 || !block) return
    const r = block.getBoundingClientRect()
    list.current!.scrollTop += r.top + ((i % BLOCK) / BLOCK) * r.height - list.current!.getBoundingClientRect().top - list.current!.clientHeight / 2
    setTimeout(() => lineOf(id)?.scrollIntoView({ block: 'center' }), 120)
  }
  const tick = (ms: number): void => {
    if (cursor.current) cursor.current.style.left = `${(ms / Math.max(1, info.durationMs)) * 100}%`
    const s = segs.findLast((x) => x.t0 <= ms + 50)
    if (!s || s.id === now) return
    // Do not scroll while the user is reading elsewhere or editing.
    if ((jumped.current || now < 0 || inSight(now)) && !(document.activeElement instanceof HTMLTextAreaElement)) reveal(s.id)
    jumped.current = false
    setNow(s.id)
  }
  const act = useRef<Actions>(null!)
  act.current = { seek, save, editSpeaker: (id, anchor) => setEditing({ id, anchor }), pickSpeaker: (s, anchor) => setPicking({ s, anchor }) }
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
        <input className="title" aria-label={t('name')} value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => {
          const next = title.trim()
          if (!next || next === info.title) return setTitle(info.title)
          setInfo((i) => ({ ...i, title: next }))
          void api.renameSession(info.id, next)
        }} />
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
        {info.hasPrevious && !mine && <button className="icon" aria-label={t('swapPrevious')} title={t('swapPrevious')} onClick={() => void api.swapPrevious(info.id).then(() => { load(); refresh() })}><History size={17} /></button>}
        {info.hasOriginal && !mine && <button className="icon" aria-label={t('restoreOriginal')} title={t('restoreOriginal')} onClick={() => setConfirm('original')}><Undo2 size={17} /></button>}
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
      {lost !== null && (
        <div className="notice" role="alert">
          <span>{t('editLost')}{lost && <> <q>{lost}</q></>}</span>
          <button className="btn small" onClick={() => setLost(null)}>{t('close')}</button>
        </div>
      )}
      {gaps.length > 0 && (
        <p className="hint gaps">
          {t('gaps')}{' '}
          {gaps.slice(0, 8).map((g) => <button key={g.atMs} className="link num" disabled={!info.hasAudio} onClick={() => seek(Math.max(0, g.atMs - 2000))}>{t('gapAt', { at: clock(g.atMs), t: clock(g.lostMs) })}</button>)}
          {gaps.length > 8 && ` ${t('gapsMore', { n: gaps.length - 8 })}`}
        </p>
      )}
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
      <SpeakerTimeline segments={segs} speakers={speakers} durationMs={info.durationMs} cursor={cursor} only={only} onOnly={setOnly} onSeek={seek} onOpen={(id, anchor) => setEditing({ id, anchor })} />
      {editing && <SpeakerEditor key={editing.id} sessionId={info.id} {...editing} speakers={speakers} segments={segs} onClose={() => setEditing(null)} onChange={load} />}
      {picking && <SpeakerPicker key={picking.s.id} anchor={picking.anchor} speakers={speakers} value={picking.s.spk} onPick={(spk) => save(picking.s, { spk })} onClose={() => setPicking(null)} />}
      <div className="scroll captions" ref={list}>
        {blocks.map((b, i) => (
          <Block key={i} open={i < 2} items={b.items} before={b.before} now={playing && b.items.some((x) => x.id === now) ? now : -1} mode={mode} query={sought} speakers={speakers} hasAudio={info.hasAudio} srcLang={info.srcLang} tgtLang={info.tgtLang} act={act} />
        ))}
      </div>
      {info.hasAudio ? (
        <Player id={info.id} durationMs={info.durationMs} audio={audio} onTick={tick} onJump={() => (jumped.current = true)} onPlaying={setPlaying} />
      ) : !(info.incomplete && !info.durationMs) && <p className="hint player">{t('noAudio')}</p>}
      {confirm === 'redo' && (
        <Confirm harmless text={info.oldEdits ? `${t('redoConfirm')} ${t('redoOld')}` : t('redoConfirm')} action={t('redo')} onNo={() => setConfirm(null)} onYes={() => { setConfirm(null); void api.redoSession(info.id).then(refresh) }} />
      )}
      {confirm === 'original' && (
        <Confirm harmless text={t('restoreConfirm')} action={t('restoreOriginal')} onNo={() => setConfirm(null)} onYes={() => { setConfirm(null); void api.restoreOriginal(info.id).then(() => { load(); refresh() }) }} />
      )}
      {confirm === 'delete' && (
        <Confirm text={t('deleteConfirm', { name: title })} action={t('delete')} onNo={() => setConfirm(null)} onYes={() => { setConfirm(null); void api.deleteSession(info.id).then(back) }} />
      )}
    </section>
  )
}
