import { FileUp, Languages, Plus, Trash2, X } from 'lucide-react'
import { memo, useCallback, useEffect, useState } from 'react'
import type { Glossary, GlossaryTerm } from '../../shared/types'
import type { Key } from './i18n'
import { api, useT } from './store'
import { morph } from './motion'
import { Confirm, Switch } from './ui'

const blank = (name = ''): Glossary => ({ id: '', name, enabled: true, builtin: false, terms: [{ src: '', tgt: '' }] })

export function GlossaryView() {
  const t = useT()
  const [all, setAll] = useState<Glossary[]>([])
  const [edit, setEdit] = useState<{ g: Glossary; note?: string } | null>(null)
  const [message, setMessage] = useState('')
  const load = (): void => void api.glossaries().then(setAll)
  useEffect(load, [])

  const toggle = async (g: Glossary, enabled: boolean): Promise<void> => {
    setAll((x) => x.map((y) => (y.id === g.id ? { ...y, enabled } : y)))
    await api.saveGlossary({ ...g, enabled }).catch((e) => {
      load() // the switch reflects the saved state
      throw e
    })
  }
  const importFile = async (): Promise<void> => {
    setMessage('')
    const r = await api.importTerms().catch(() => undefined)
    if (r === undefined) return setMessage(t('readFailed'))
    if (!r) return
    if (!r.terms.length) return setMessage(t(r.problem ? ({ encrypted: 'fileEncrypted', 'too-large': 'fileTooLarge', 'old-format': 'fileOld' } as const)[r.problem] : 'noTermsFound'))
    setEdit({ g: { ...blank(r.name), terms: r.terms }, note: r.kind === 'material' ? t('reviewMaterial', { n: r.terms.length }) : undefined })
  }

  if (edit) return <Editor initial={edit.g} note={edit.note} close={() => { morph('back', () => setEdit(null)); load() }} />
  const own = all.filter((g) => !g.builtin)
  const active = all.filter((g) => g.enabled).reduce((a, g) => a + g.terms.length, 0)
  const list = (items: Glossary[]) => (
    <ul className="glossaries">
      {items.map((g) => (
        <li key={g.id}>
          <button className="name" disabled={g.builtin} onClick={() => morph('forward', () => setEdit({ g }))}>
            <strong>{g.name}</strong>
            <span className="num">{t('terms', { n: g.terms.length })}</span>
          </button>
          <Switch label={`${t('enabled')} ${g.name}`} on={g.enabled} onChange={(v) => void toggle(g, v)} />
        </li>
      ))}
    </ul>
  )
  return (
    <section className="page">
      <h1>{t('glossary')}</h1>
      <p className="hint wide">{t('importHint')}</p>
      <div className="actions">
        <button className="btn primary" onClick={() => void importFile()}><FileUp size={16} /> {t('importFile')}</button>
        <button className="btn" onClick={() => morph('forward', () => setEdit({ g: blank() }))}><Plus size={16} /> {t('newGlossary')}</button>
      </div>
      {message && <p className="warn" role="status">{message}</p>}
      <h2>{t('own')}</h2>
      {own.length ? list(own) : <p className="hint">{t('noOwn')}</p>}
      <h2>{t('builtin')}</h2>
      {active > 120 && <p className="hint">{t('tooMany')}</p>}
      {list(all.filter((g) => g.builtin))}
    </section>
  )
}

/** Memoized: a list may contain 2000 terms, and typing in one row must not re-render the others. */
const TermRow = memo(function TermRow({ i, x, set, remove }: { i: number; x: GlossaryTerm; set(i: number, p: Partial<GlossaryTerm>): void; remove(i: number): void }) {
  const t = useT()
  return (
    <tr>
      <td><input aria-label={t('termSrc')} value={x.src} onChange={(e) => set(i, { src: e.target.value })} /></td>
      <td><input aria-label={t('termTgt')} value={x.tgt} onChange={(e) => set(i, { tgt: e.target.value })} /></td>
      <td><button className="icon" aria-label={t('remove')} title={t('remove')} onClick={() => remove(i)}><X size={15} /></button></td>
    </tr>
  )
})

function Editor({ initial, note, close }: { initial: Glossary; note?: string; close(): void }) {
  const t = useT()
  const [g, setG] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null)
  const [failed, setFailed] = useState<Key | null>(null)
  const set = useCallback((i: number, p: Partial<GlossaryTerm>): void => setG((c) => ({ ...c, terms: c.terms.map((x, k) => (k === i ? { ...x, ...p } : x)) })), [])
  const remove = useCallback((i: number): void => setG((c) => ({ ...c, terms: c.terms.filter((_, k) => k !== i) })), [])
  const fill = async (): Promise<void> => {
    setBusy(true)
    setFailed(null)
    try {
      const terms = await api.translateTerms(g.terms.filter((x) => x.src.trim()))
      // The user may have typed in the meantime, so only empty fields are filled.
      const found = new Map(terms.map((x) => [x.src, x.tgt]))
      setG((c) => ({ ...c, terms: c.terms.map((x) => (x.tgt ? x : { ...x, tgt: found.get(x.src) ?? '' })) }))
      if (terms.some((x) => !x.tgt)) setFailed('fillPartly')
    } catch (e) {
      setFailed(String(e).includes('busy') ? 'fillBusy' : 'fillFailed') // the list remains unchanged
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="page editor">
      <header>
        <input className="title" autoFocus={!initial.name} aria-label={t('name')} placeholder={t('name')} value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} />
        <button className="btn" disabled={busy || !g.terms.some((x) => x.src && !x.tgt)} onClick={() => void fill()}><Languages size={16} /> {t(busy ? 'filling' : 'fillTranslations')}</button>
        <button className="btn" onClick={() => (g === initial ? close() : setConfirm('discard'))}>{t('cancel')}</button>
        <button className="btn primary" disabled={busy || !g.name.trim()} onClick={() => void api.saveGlossary(g).then(close, () => setFailed('saveFailed'))}>{t('save')}</button>
        {g.id && <button className="icon" aria-label={t('delete')} title={t('delete')} onClick={() => setConfirm('delete')}><Trash2 size={17} /></button>}
      </header>
      {note && <p className="hint wide">{note}</p>}
      {failed && <p className="warn" role="alert">{t(failed)}</p>}
      <div className="scroll">
        <table className="terms">
          <thead><tr><th>{t('termSrc')}</th><th>{t('termTgt')}</th><th /></tr></thead>
          <tbody>
            {g.terms.map((x, i) => <TermRow key={i} i={i} x={x} set={set} remove={remove} />)}
          </tbody>
        </table>
        <button className="btn" onClick={() => setG({ ...g, terms: [...g.terms, { src: '', tgt: '' }] })}><Plus size={16} /> {t('addTerm')}</button>
      </div>
      {confirm === 'discard' && <Confirm text={t('discardText')} action={t('discard')} onNo={() => setConfirm(null)} onYes={close} />}
      {confirm === 'delete' && <Confirm text={t('deleteGlossary', { name: g.name })} action={t('delete')} onNo={() => setConfirm(null)} onYes={() => void api.deleteGlossary(g.id).then(close)} />}
    </section>
  )
}
