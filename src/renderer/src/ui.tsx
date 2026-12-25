import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { errorText } from './i18n'
import { notify, useStore, useT } from './store'

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange(v: boolean): void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} className="switch" disabled={disabled} onClick={() => onChange(!on)}>
      <span />
    </button>
  )
}

export function Segmented<V extends string>({ value, options, onChange, label }: {
  value: V
  options: { value: V; label: string }[]
  onChange(v: V): void
  label: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null)
  const names = options.map((o) => o.label).join()
  useLayoutEffect(() => {
    const b = ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (b) setThumb({ x: b.offsetLeft, w: b.offsetWidth })
  }, [value, names])
  return (
    <div className="segmented" role="radiogroup" aria-label={label} ref={ref}>
      {thumb && <i className="thumb" style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} aria-hidden />}
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Notice({ openSettings }: { openSettings(): void }) {
  const t = useT()
  const lang = useStore((s) => s.settings.uiLang)
  const notice = useStore((s) => s.notice)
  if (!notice) return null
  // For file errors the detail is the file name; otherwise it is a technical message.
  const name = /^(import|redo|job)/.test(notice.code) ? notice.detail : undefined
  return (
    <div className="notice" role="alert">
      <span>{name && <strong>{name} </strong>}{errorText(lang, notice.code)}</span>
      {['model-missing', 'model-load', 'slow-hardware', 'translator-start'].includes(notice.code) && (
        <button className="btn small" onClick={openSettings}>{t('settings')}</button>
      )}
      <button className="btn small" onClick={() => notify(null)}>{t('close')}</button>
    </div>
  )
}

/** Error boundary: a failure in one page must not leave an empty window during a lecture. */
export class Guard extends Component<{ children: ReactNode; text: string; action: string }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div className="empty" role="alert">
        <p>{this.props.text}</p>
        <button className="btn primary" onClick={() => location.reload()}>{this.props.action}</button>
      </div>
    )
  }
}

export function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="row">
      <div className="row-text">
        <div>{label}</div>
        {hint && <p>{hint}</p>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  )
}

export function Confirm({ text, action, harmless, onYes, onNo }: { text: string; action: string; harmless?: boolean; onYes(): void; onNo(): void }) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} className="confirm" onClose={onNo}>
      <p>{text}</p>
      <div className="actions">
        <button className="btn" autoFocus onClick={onNo}>{t('cancel')}</button>
        <button className={`btn ${harmless ? 'primary' : 'danger'}`} onClick={onYes}>{action}</button>
      </div>
    </dialog>
  )
}
