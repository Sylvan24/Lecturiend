import { useState } from 'react'
import type { AppUpdate } from '../../shared/update'
import type { Key } from './i18n'
import { api, setSettings, useStore, useT } from './store'
import { Confirm, Row, Switch } from './ui'

const mb = (n: number): string => `${Math.round(n / 1e6)} MB`
const percent = (u: AppUpdate): number => Math.floor((u.progress ?? 0) * 100)

function hintOf(u: AppUpdate, t: ReturnType<typeof useT>): string {
  const v = u.version ?? ''
  switch (u.state) {
    case 'idle': return ''
    case 'checking': return t('engineChecking')
    case 'latest': return t('upToDate')
    case 'available': return t(u.progress ? 'updatePartial' : 'updateNew', { v, size: mb(u.size ?? 0), p: `${percent(u)}%` })
    case 'manual': return t('newVersion', { v })
    case 'downloading': return t('updateDownloading', { v, p: `${percent(u)}%` })
    case 'verifying': return t('updateVerifying')
    case 'ready': return t('updateReady', { v })
    case 'installing': return t('updateInstalling')
    case 'error': return t(`updateError-${u.error ?? 'failed'}` as Key)
  }
}

/** Version of the application, its update, and the options for automatic searches and downloads. */
export function AppVersion() {
  const t = useT()
  const u = useStore((x) => x.update)
  const s = useStore((x) => x.settings)
  const version = useStore((x) => x.version)
  const busy = useStore((x) => x.sessionId !== null || x.completion !== null)
  const [sure, setSure] = useState(false)
  const hint = hintOf(u, t)
  const button = (label: Key, run: () => void, primary = true, disabled = false) => (
    <button className={primary ? 'btn primary' : 'btn'} disabled={disabled} title={disabled && busy ? t('engineBusy') : undefined} onClick={run}>{t(label)}</button>
  )
  const install = (): void => setSure(true)
  return (
    <>
      <Row
        label={t('appVersion', { v: version })}
        hint={hint && <>
          <span role="status" className={u.state === 'error' ? 'warn' : undefined}>{hint}</span>
          {u.notes && u.state !== 'error' && <><br /><span className="notes">{u.notes[s.uiLang]}</span></>}
        </>}
      >
        {u.state === 'downloading' ? button('cancel', () => void api.cancelUpdate(), false)
          : u.state === 'ready' || u.error === 'not-installed' ? button('updateInstall', install, true, busy)
          : u.state === 'manual' ? button('openRelease', () => void api.openLink('https://github.com/Sylvan24/Lecturiend/releases'))
          : u.state === 'available' || (u.state === 'error' && u.version) ? button(u.state === 'error' ? 'retry' : u.progress ? 'updateContinue' : 'engineDownload', () => void api.downloadUpdate())
          : button('checkUpdate', () => void api.checkUpdate(), false, ['checking', 'verifying', 'installing'].includes(u.state))}
        <button className="btn" onClick={() => void api.openLink('https://github.com/Sylvan24/Lecturiend')}>{t('sourceCode')}</button>
        <button className="btn" onClick={() => void api.openLicenses()}>{t('licenses')}</button>
      </Row>
      {u.state === 'downloading' && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent(u)}><span style={{ transform: `scaleX(${u.progress ?? 0})` }} /></div>
      )}
      <Row label={t('updateChecks')} hint={t('updateChecksHint')}><Switch label={t('updateChecks')} on={s.updateChecks} onChange={(updateChecks) => void setSettings({ updateChecks })} /></Row>
      <Row label={t('appDownloads')} hint={t('appDownloadsHint')}><Switch label={t('appDownloads')} disabled={!s.updateChecks} on={s.updateChecks && s.appDownloads} onChange={(appDownloads) => void setSettings({ appDownloads })} /></Row>
      <Row label={t('engineDownloads')} hint={t('engineDownloadsHint')}><Switch label={t('engineDownloads')} disabled={!s.updateChecks} on={s.updateChecks && s.engineDownloads} onChange={(engineDownloads) => void setSettings({ engineDownloads })} /></Row>
      {sure && <Confirm harmless text={t('updateAsk', { v: u.version ?? '' })} action={t('updateInstall')} onNo={() => setSure(false)} onYes={() => { setSure(false); void api.installUpdate() }} />}
    </>
  )
}
