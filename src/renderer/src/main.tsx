import { BookA, Captions, History, Settings } from 'lucide-react'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GlossaryView } from './Glossary'
import { HistoryView } from './History'
import { morph } from './motion'
import { LanguagePair, LiveView } from './Live'
import { DataFolder, DownloadPanel, SettingsView, useModels } from './Settings'
import { PowerBadge } from './power'
import { initStore, setSettings, useStore, useT } from './store'
import { Guard } from './ui'
import './style.css'

type Tab = 'live' | 'history' | 'glossary' | 'settings'

function Welcome() {
  const t = useT()
  const { models, missing } = useModels()
  return (
    <main className="welcome">
      <h1>{t('welcome')}</h1>
      <p>{t('welcomeSub')}</p>
      <h2>{t('setupLang')}</h2>
      <LanguagePair disabled={false} />
      <h2>{t('setupModels')}</h2>
      {missing.length > 0 ? <DownloadPanel missing={missing} /> : models.length > 0 && <p>{t('modelsReady')}</p>}
      <DataFolder />
      <button className="btn primary" disabled={!models.length || missing.length > 0} onClick={() => void setSettings({ onboarded: true })}>{t('begin')}</button>
    </main>
  )
}

function App() {
  const t = useT()
  const [tab, setTab] = useState<Tab>('live')
  const onboarded = useStore((s) => s.settings.onboarded)
  const lang = useStore((s) => s.settings.uiLang)
  const running = useStore((s) => s.sessionId !== null)
  useEffect(() => { document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en' }, [lang])
  const items = [['live', Captions], ['history', History], ['glossary', BookA], ['settings', Settings]] as const
  return (
    <>
      <div className="titlebar"><span>Lecturiend</span>{onboarded && <PowerBadge />}</div>
      {!onboarded ? <Welcome /> : (
        <div className="shell">
          <nav>
            {items.map(([id, Icon]) => (
              <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => tab !== id && morph('tab', () => setTab(id))}>
                <Icon size={20} strokeWidth={1.75} />
                <span>{t(id)}</span>
                {id === 'live' && running && <i className="dot" aria-hidden />}
              </button>
            ))}
          </nav>
          <main>
            <Guard key={tab} text={t('pageFailed')} action={t('reload')}>
              {tab === 'live' && <LiveView openSettings={() => setTab('settings')} />}
              {tab === 'history' && <HistoryView openSettings={() => setTab('settings')} />}
              {tab === 'glossary' && <GlossaryView />}
              {tab === 'settings' && <SettingsView />}
            </Guard>
          </main>
        </div>
      )}
    </>
  )
}

void initStore().then(() => createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>))
