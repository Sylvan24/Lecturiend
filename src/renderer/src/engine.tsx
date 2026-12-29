import { useState } from 'react'
import type { CudaStatus } from '../../shared/cuda'
import type { EngineStatus } from '../../shared/engine'
import type { Key } from './i18n'
import { api, useStore, useT } from './store'
import { Confirm, Row } from './ui'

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

function cudaHint(c: CudaStatus, t: ReturnType<typeof useT>): string {
  const { download: d } = c
  if (c.obstacle) return t(c.obstacle === 'driver' ? 'cudaDriver' : 'cudaCard')
  switch (d.state) {
    case 'checking': return t('engineChecking')
    case 'downloading': return t('cudaDownloading', { p: `${Math.floor((d.progress ?? 0) * 100)}%` })
    case 'verifying': return t('engineVerifying')
    case 'error': return t(d.error === 'self-test' ? 'cudaTest' : (`engineError-${d.error ?? 'failed'}` as Key))
  }
  if (c.active) return t('cudaActive', { v: c.installed ?? '' })
  if (c.failed) return t('cudaFailed')
  if (d.state === 'available') return t('cudaOffer', { size: mb(d.size ?? 0) })
  return t(d.state === 'missing' ? 'cudaMissing' : 'cudaOff')
}

/** Optional component for NVIDIA cards. Not shown on computers without one. */
export function CudaSettings() {
  const t = useT()
  const c = useStore((x) => x.cuda)
  const updatable = useStore((x) => x.engineInUse.updatable)
  const busy = useStore((x) => x.sessionId !== null || x.completion !== null)
  const [drop, setDrop] = useState(false)
  const { download: d } = c
  if (!c.card) return null
  const working = d.state === 'checking' || d.state === 'verifying'
  return (
    <>
      <Row label={t('cuda')} hint={<span role="status" className={d.state === 'error' || c.failed ? 'warn' : undefined}>{cudaHint(c, t)}</span>}>
        {d.state === 'downloading' ? <button className="btn" onClick={() => void api.cancelCuda()}>{t('cancel')}</button> : (
          <>
            {c.installed && !working && <button className="btn" disabled={busy} title={busy ? t('engineBusy') : undefined} onClick={() => setDrop(true)}>{t('remove')}</button>}
            {c.failed ? <button className="btn" disabled={busy || working} title={busy ? t('engineBusy') : undefined} onClick={() => void api.retryCuda()}>{t('retry')}</button>
              : !c.active && !c.obstacle && updatable && (
                d.state === 'available' || (d.state === 'error' && d.version)
                  ? <button className="btn" onClick={() => void api.installCuda()}>{t(d.state === 'error' ? 'retry' : 'engineDownload')}</button>
                  : <button className="btn" disabled={working} onClick={() => void api.checkCuda()}>{t('cudaCheck')}</button>
              )}
          </>
        )}
      </Row>
      {d.state === 'downloading' && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((d.progress ?? 0) * 100)}><span style={{ transform: `scaleX(${d.progress ?? 0})` }} /></div>
      )}
      {drop && <Confirm harmless text={t('cudaRemove')} action={t('remove')} onNo={() => setDrop(false)} onYes={() => void api.removeCuda().finally(() => setDrop(false))} />}
    </>
  )
}

/** Version and updates of the engine, which is independent of the version of the application. */
export function EngineSettings() {
  const t = useT()
  const e = useStore((x) => x.engineInUse)
  const lang = useStore((x) => x.settings.uiLang)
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
          {t(e.source === 'bundled' ? 'engineBundled' : 'engineExternal')}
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
      {e.rollback && (
        <Row label={t('engineBack')} hint={t(e.rollback.source === 'bundled' ? 'engineBackBundled' : 'engineBackHint', { v: e.rollback.version })}>
          <button className="btn" disabled={busy} onClick={() => setBack(true)}>{t('engineBackDo')}</button>
        </Row>
      )}
      {back && e.rollback && <Confirm harmless text={t('engineBackAsk', { v: e.rollback.version })} action={t('engineBackDo')} onNo={() => setBack(false)} onYes={() => void api.rollbackEngine().finally(() => setBack(false))} />}
    </>
  )
}
