import { useEffect, useState } from 'react'
import { TIERS } from '../../shared/catalog'
import type { RuntimeProfile } from '../../shared/runtime'
import type { HardwareInfo, ModelStatus, Person, TierId } from '../../shared/types'
import { EngineSettings } from './engine'
import { AppVersion } from './update'
import type { Key } from './i18n'
import { api, gb, patch, setSettings, useStore, useT } from './store'
import { Confirm, Row, Segmented, Switch } from './ui'

const TIER_IDS: TierId[] = ['quality', 'balanced', 'light', 'cpu']
const tierKey = (t: TierId): Key => ({ quality: 'tierQuality', balanced: 'tierBalanced', light: 'tierLight', cpu: 'tierCpu' })[t] as Key

/** Qwen3-ASR is used for lectures in Chinese only. */
const purpose = (m: ModelStatus): Key =>
  m.id === 'refine-l' || m.id === 'refine-s' ? 'useRefineZh' : ({ vad: 'useVad', stream: 'useStream', refine: 'useRefine', mt: 'useMt', diar: 'useDiar', voice: 'useVoice' } as const)[m.role]

export function useModels(): { models: ModelStatus[]; missing: ModelStatus[]; reload(): void } {
  const [models, setModels] = useState<ModelStatus[]>([])
  const phase = useStore((s) => s.download?.phase)
  const dir = useStore((s) => s.settings.dataDir)
  const tier = useStore((s) => s.tier)
  const srcLang = useStore((s) => s.settings.srcLang)
  const reload = (): void => void api.modelStatus().then(setModels)
  useEffect(reload, [phase, dir, srcLang])
  return { models, missing: models.filter((m) => !m.installed && m.usedBy.includes(tier)), reload }
}

function duration(seconds: number, zh: boolean): string {
  if (!Number.isFinite(seconds)) return '…'
  const m = Math.ceil(seconds / 60)
  return m >= 60 ? (zh ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${Math.floor(m / 60)} h ${m % 60} min`) : zh ? `${m} 分钟` : `${m} min`
}

export function DownloadPanel({ missing }: { missing: ModelStatus[] }) {
  const t = useT()
  const tier = useStore((s) => s.tier)
  const d = useStore((s) => s.download)
  const s = useStore((x) => x.settings)
  const [running, setRunning] = useState(d?.phase === 'downloading' || d?.phase === 'verifying')
  const go = (): void => {
    setRunning(true)
    patch({ download: null })
    void api.downloadModels(tier).finally(() => setRunning(false))
  }
  const total = missing.reduce((a, m) => a + m.bytes, 0)
  const failed = !running && d?.phase === 'error'
  return (
    <div className="download">
      {running ? (
        <>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={d ? Math.round((d.overallReceived / d.overallTotal) * 100) : 0}>
            <span style={{ transform: `scaleX(${d ? d.overallReceived / d.overallTotal : 0})` }} />
          </div>
          <p className="num">
            {d ? `${t(d.phase === 'verifying' ? 'verifying' : 'downloading')} ${d.name}，${gb(d.overallReceived)} / ${gb(d.overallTotal)}` : t('downloading')}
            {d && d.bytesPerSecond > 0 && `，${gb(d.bytesPerSecond)}/s，${t('remaining', { t: duration((d.overallTotal - d.overallReceived) / d.bytesPerSecond, s.uiLang === 'zh') })}`}
          </p>
          <button className="btn" onClick={() => void api.cancelDownload()}>{t('pause')}</button>
        </>
      ) : (
        <>
          <p>{t('needModels', { size: gb(total) })}</p>
          {failed && <p className="warn">{t(d?.error === 'disk-full' ? 'diskFull' : 'downloadFailed')}</p>}
          <div className="actions">
            <button className="btn primary" onClick={go}>{failed ? t('retry') : t('downloadAll', { size: gb(total) })}</button>
            <label className="check"><input type="checkbox" checked={s.useMirror} onChange={(e) => void setSettings({ useMirror: e.target.checked })} /> {t('mirror')}</label>
          </div>
        </>
      )}
    </div>
  )
}

export function DataFolder() {
  const t = useT()
  const s = useStore((x) => x.settings)
  const [moving, setMoving] = useState(false)
  const [failed, setFailed] = useState<Key | null>(null)
  const engine = useStore((x) => x.engine)
  return (
    <Row label={t('dataDir')} hint={<>{t('dataDirHint')}<br /><code>{s.dataDir}</code>{failed && <span className="warn" role="alert"><br />{t(failed)}</span>}</>}>
      <button className="btn" disabled={moving || engine !== 'idle' && engine !== 'error'} onClick={() => { setMoving(true); setFailed(null); void api.chooseDataDir().catch((e) => setFailed(String(e).includes('disk-full') ? 'moveFull' : 'moveFailed')).finally(() => setMoving(false)) }}>{t(moving ? 'moving' : 'change')}</button>
    </Row>
  )
}

/** Voices enrolled by the user. */
function People() {
  const t = useT()
  const [people, setPeople] = useState<Person[]>([])
  const [remove, setRemove] = useState<Person | null>(null)
  const load = (): void => void api.people().then(setPeople)
  useEffect(load, [])
  const save = (p: Person): void => {
    setPeople((all) => all.map((x) => (x.id === p.id ? p : x)))
    void api.savePerson(p)
  }
  if (!people.length) return <p className="hint">{t('noPeople')}</p>
  return (
    <>
      <p className="hint">{t('peopleHint')}</p>
      <ul className="people">
        {people.map((p) => (
          <li key={p.id}>
            <input aria-label={t('name')} defaultValue={p.name} onBlur={(e) => e.target.value.trim() && save({ ...p, name: e.target.value.trim() })} />
            <select aria-label={t('role')} value={p.role ?? ''} onChange={(e) => save({ ...p, role: (e.target.value || null) as Person['role'] })}>
              <option value="">{t('noRole')}</option>
              {(['teacher', 'student', 'other'] as const).map((r) => <option key={r} value={r}>{t(r)}</option>)}
            </select>
            <Switch label={t('recognize', { name: p.name })} on={p.enabled} onChange={(enabled) => save({ ...p, enabled })} />
            <button className="link" onClick={() => setRemove(p)}>{t('delete')}</button>
          </li>
        ))}
      </ul>
      {remove && <Confirm text={t('deletePerson', { name: remove.name })} action={t('delete')} onNo={() => setRemove(null)} onYes={() => void api.deletePerson(remove.id).then(() => { setRemove(null); load() })} />}
    </>
  )
}

/** Configuration derived from the hardware. */
function Hardware({ running }: { running: boolean }) {
  const t = useT()
  const [p, setP] = useState<RuntimeProfile | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => void api.runtimeProfile().then(setP), [])
  if (!p) return null
  const { topology: c, bandwidth, threads, system } = p
  const facts = [
    system.brand,
    c.slow ? t('hwHybrid', { p: c.fast, e: c.slow }) : t('hwCores', { n: c.fast }),
    t('hwPerModel', { n: threads.stream === threads.read ? threads.stream : `${threads.stream}–${threads.read}` }),
    bandwidth && t('hwBandwidth', { n: Math.round(Math.max(...Object.values(bandwidth))) })
  ]
  const renew = (): void => {
    setBusy(true)
    void api.renewProfile().then(setP).finally(() => setBusy(false))
  }
  return (
    <Row label={t('hwConfig')} hint={<>{facts.filter(Boolean).join(t('comma'))}<br />{t('hwHint')}</>}>
      <button className="btn" disabled={busy || running} onClick={renew}>{t(busy ? 'hwBusy' : 'hwRenew')}</button>
    </Row>
  )
}

export function SettingsView() {
  const t = useT()
  const s = useStore((x) => x.settings)
  const tier = useStore((x) => x.tier)
  const running = useStore((x) => x.sessionId !== null)
  const power = useStore((x) => x.power)
  const { models, missing, reload } = useModels()
  const [hw, setHw] = useState<HardwareInfo | null>(null)
  const [drop, setDrop] = useState<ModelStatus | null>(null)
  useEffect(() => void api.hardware().then(setHw), [])
  const gpu = hw?.gpus.find((g) => !g.integrated)
  const o = s.overlay
  const setOverlay = (p: Partial<typeof o>): void => void setSettings({ overlay: { ...o, ...p } })

  return (
    <section className="page settings">
      <h1>{t('settings')}</h1>

      <h2>{t('performance')}</h2>
      <Row
        label={t('level')}
        hint={<>{hw && (gpu ? t('detected', { gpu: gpu.name, tier: t(tierKey(hw.recommended)) }) : t('detectedCpu', { tier: t(tierKey(hw.recommended)) }))} {running && t('lockedWhileRunning')}</>}
      >
        <select aria-label={t('level')} disabled={running} value={s.tier} onChange={(e) => void setSettings({ tier: e.target.value as typeof s.tier })}>
          <option value="auto">{t('perfAuto')}</option>
          {TIER_IDS.map((x) => (
            <option key={x} value={x} disabled={TIERS[x].gpu && hw !== null && !gpu}>{t(tierKey(x))}（{t(`${tierKey(x)}D` as Key)}）</option>
          ))}
        </select>
      </Row>
      <Hardware running={running} />
      {missing.length > 0 && <DownloadPanel missing={missing} />}
      <table className="models">
        <tbody>
          {models.filter((m) => m.installed || m.usedBy.length > 0).map((m) => (
            <tr key={m.id} className={m.usedBy.includes(tier) ? '' : 'unused'}>
              <td>{m.name}</td>
              <td className="num">{gb(m.bytes)}</td>
              <td>{t(purpose(m))}</td>
              <td>{t(m.installed ? 'installed' : 'notInstalled')}</td>
              <td>{m.installed && !running && <button className="link" onClick={() => setDrop(m)}>{t('remove')}</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {drop && <Confirm text={t('removeModel', { name: drop.name, size: gb(drop.bytes) })} action={t('remove')} onNo={() => setDrop(null)} onYes={() => void api.removeModel(drop.id).then(() => { setDrop(null); reload() })} />}

      <h2>{t('storage')}</h2>
      <DataFolder />
      <Row label={t('record')} hint={t('recordHint')}><Switch label={t('record')} on={s.recordAudio} onChange={(recordAudio) => void setSettings({ recordAudio })} /></Row>

      <h2>{t('speakers')}</h2>
      <Row label={t('tellApart')} hint={t('tellApartHint')}><Switch label={t('tellApart')} disabled={running} on={s.speakers} onChange={(speakers) => void setSettings({ speakers })} /></Row>
      <People />

      <h2>{t('overlay')}</h2>
      <Row label={t('live')}>
        <Segmented label={t('overlay')} value={o.mode} onChange={(mode) => setOverlay({ mode })} options={[{ value: 'both', label: t('both') }, { value: 'target', label: t('target') }, { value: 'source', label: t('source') }]} />
      </Row>
      <Row label={t('textSize')}><input type="range" aria-label={t('textSize')} min={16} max={64} step={2} value={o.fontSize} onChange={(e) => setOverlay({ fontSize: Number(e.target.value) })} /><output className="num">{o.fontSize}</output></Row>
      <Row label={t('opacity')}><input type="range" aria-label={t('opacity')} min={0} max={1} step={0.05} value={o.opacity} onChange={(e) => setOverlay({ opacity: Number(e.target.value) })} /><output className="num">{Math.round(o.opacity * 100)}%</output></Row>
      <Row label={t('lines')}><Segmented label={t('lines')} value={String(o.lines)} onChange={(v) => setOverlay({ lines: Number(v) })} options={['1', '2', '3', '4'].map((v) => ({ value: v, label: v }))} /></Row>
      <Row label={t('textColor')}><input type="color" aria-label={t('textColor')} value={o.textColor} onChange={(e) => setOverlay({ textColor: e.target.value })} /></Row>
      <Row label={t('clickThrough')} hint={t('clickThroughHint')}><Switch label={t('clickThrough')} on={o.clickThrough} onChange={(clickThrough) => setOverlay({ clickThrough })} /></Row>

      <h2>{t('appearance')}</h2>
      <Row label={t('uiLang')}><Segmented label={t('uiLang')} value={s.uiLang} onChange={(uiLang) => void setSettings({ uiLang })} options={[{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]} /></Row>
      <Row label={t('theme')}><Segmented label={t('theme')} value={s.theme} onChange={(theme) => void setSettings({ theme })} options={[{ value: 'system', label: t('system') }, { value: 'light', label: t('light') }, { value: 'dark', label: t('dark') }]} /></Row>
      <Row label={t('glass')} hint={t('glassHint')}><Switch label={t('glass')} on={s.glass} onChange={(glass) => void setSettings({ glass })} /></Row>

      <h2>{t('power')}</h2>
      <Row label={t('powerShow')} hint={<>{t('powerNote')}{s.power && power?.state === 'unsupported' && <> {t('powerNotHere')}</>}</>}><Switch label={t('powerShow')} on={s.power} onChange={(power) => void setSettings({ power })} /></Row>

      <h2>{t('about')}</h2>
      <AppVersion />
      <EngineSettings backend={gpu && TIERS[tier].gpu ? `Vulkan, ${gpu.name}` : hw ? `CPU, ${hw.cpu}` : ''} />
      <Row label={t('logs')} hint={t('logsHint')}><button className="btn" onClick={() => void api.openLogs()}>{t('openLogs')}</button></Row>

      <footer className="colophon" lang="en">made with <span>❤</span> and Opus 5.6</footer>
    </section>
  )
}
