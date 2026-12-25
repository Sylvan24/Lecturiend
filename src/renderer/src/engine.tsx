import { useState } from 'react'
import type { EngineStatus } from '../../shared/engine'
import type { Key } from './i18n'
import { api, setSettings, useStore, useT } from './store'
import { Confirm, Row, Switch } from './ui'

const mb = (n: number): string => `${Math.round(n / 1e6)} MB`

function hintOf(e: EngineStatus, t: ReturnType<typeof useT>): string {
  const { update: u } = e
  if (!e.updatable) return t('engineLocked')
  const v = u.version ?? ''
  switch (u.state) {
    case 'idle': return ''
    case 'checking': return t('engineChecking')
    case 'latest': return t('engineLatest')
    case 'available': return [t('engineNew', { v, size: mb(u.size ?? 0) }), u.failedBefore ? t('engineFailedBefore') : ''].join('')
    case 'incompatible': return t('engineIncompatible', { v })
    case 'downloading': return t('engineDownloading', { v, p: `${Math.floor((u.progress ?? 0) * 100)}%` })
    case 'verifying': return t('engineVerifying')
    case 'ready': return t('engineReady', { v })
    case 'error': return t(`engineError-${u.error ?? 'failed'}` as Key)
  }
}

/** Version and updates of the engine, which is independent of the version of the application. */
export function EngineSettings({ backend }: { backend: string }) {
  const t = useT()
  const e = useStore((x) => x.engineInUse)
  const lang = useStore((x) => x.settings.uiLang)
  const checks = useStore((x) => x.settings.engineChecks)
  const busy = useStore((x) => x.sessionId !== null || x.completion !== null)
  const [back, setBack] = useState(false)
  const [later, setLater] = useState(false)
  const { update: u } = e
  const hint = hintOf(e, t)
  const notes = u.notes && ['available', 'downloading', 'verifying', 'ready'].includes(u.state) ? u.notes[lang] : ''
  return (
    <>
      <Row
        label={t('engineVersion', { v: e.version })}
        hint={<>
          {t(e.source === 'bundled' ? 'engineBundled' : 'engineExternal')}{t('comma')}{backend}
          {hint && <><br /><span role="status" className={u.state === 'error' ? 'warn' : undefined}>{hint}</span></>}
          {notes && <><br /><span className="notes">{notes}</span></>}
        </>}
      >
        {u.state === 'downloading' ? <button className="btn" onClick={() => void api.cancelEngine()}>{t('cancel')}</button>
          : u.state === 'ready' ? !later && (
            <>
              <button className="btn" onClick={() => setLater(true)}>{t('engineLater')}</button>
              <button className="btn primary" disabled={busy} title={busy ? t('engineBusy') : undefined} onClick={() => void api.applyEngine()}>{t('engineApply')}</button>
            </>
          )
          : u.state === 'available' || (u.state === 'error' && u.version) ? <button className="btn primary" onClick={() => void api.installEngine()}>{t(u.state === 'error' ? 'retry' : 'engineDownload')}</button>
          : e.updatable && <button className="btn" disabled={u.state === 'checking' || u.state === 'verifying'} onClick={() => void api.checkEngine()}>{t('checkUpdate')}</button>}
      </Row>
      {u.state === 'downloading' && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((u.progress ?? 0) * 100)}><span style={{ transform: `scaleX(${u.progress ?? 0})` }} /></div>
      )}
      {e.updatable && <Row label={t('engineAuto')} hint={t('engineAutoHint')}><Switch label={t('engineAuto')} on={checks} onChange={(engineChecks) => void setSettings({ engineChecks })} /></Row>}
      {e.rollback && (
        <Row label={t('engineBack')} hint={t(e.rollback.source === 'bundled' ? 'engineBackBundled' : 'engineBackHint', { v: e.rollback.version })}>
          <button className="btn" disabled={busy} onClick={() => setBack(true)}>{t('engineBackDo')}</button>
        </Row>
      )}
      {back && e.rollback && <Confirm harmless text={t('engineBackAsk', { v: e.rollback.version })} action={t('engineBackDo')} onNo={() => setBack(false)} onYes={() => void api.rollbackEngine().finally(() => setBack(false))} />}
    </>
  )
}
