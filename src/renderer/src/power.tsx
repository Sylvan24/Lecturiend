import { Zap } from 'lucide-react'
import { useId } from 'react'
import type { PowerReading } from '../../shared/power'
import { useStore, useT } from './store'

/** Small values are below the accuracy of the counters and must not appear as an exact zero. */
export const watts = (w: number): string => (w < 1 ? '< 1 W' : `${w < 100 ? w.toFixed(1) : Math.round(w)} W`)

function Details({ r }: { r: PowerReading }) {
  const t = useT()
  const missing = t(r.state === 'measuring' ? 'powerMeasuring' : 'powerUnsupported')
  const estimate = (w: number | null): string => (w !== null ? `≈ ${watts(w)}` : t(!r.session ? 'powerAfterStart' : r.baselineW === null ? 'powerNoBaseline' : 'powerMeasuring'))
  return (
    <>
      <dl>
        <dt>{t('powerExtra')}</dt><dd>{estimate(r.extraW)}</dd>
        <dt>{t('powerCpu')}</dt><dd>{r.cpuW !== null ? watts(r.cpuW) : missing}</dd>
        <dt>{t('powerGpu')}</dt><dd>{r.gpuW !== null ? watts(r.gpuW) : t('powerNoCard')}</dd>
        {r.batteryW !== null && <><dt>{t('powerBattery')}</dt><dd>{watts(r.batteryW)}</dd></>}
        {r.session && r.baselineW !== null && (
          <>
            <dt>{t('powerAverage')}</dt><dd>{estimate(r.sessionW)}</dd>
            <dt>{t('powerEnergy')}</dt><dd>{r.sessionWh !== null ? `≈ ${r.sessionWh < 0.01 ? '< 0.01' : r.sessionWh.toFixed(2)} Wh` : t('powerMeasuring')}</dd>
          </>
        )}
      </dl>
      <p>{t('powerNote')}</p>
    </>
  )
}

/** Power consumption in the title bar, with details on demand. */
export function PowerBadge() {
  const t = useT()
  const r = useStore((s) => s.power)
  const on = useStore((s) => s.settings.power)
  const id = useId()
  if (!on || !r || (r.state === 'unsupported' && r.batteryW === null)) return null
  const total = r.cpuW !== null || r.gpuW !== null ? (r.cpuW ?? 0) + (r.gpuW ?? 0) : r.batteryW
  const text = r.extraW !== null ? `≈ ${watts(r.extraW)}` : total !== null ? watts(total) : '…'
  const what = t(r.extraW !== null ? 'powerExtra' : r.cpuW !== null || r.gpuW !== null ? 'powerTotal' : total !== null ? 'powerBattery' : 'powerMeasuring')
  return (
    <>
      <button className="power" popoverTarget={id} title={`${what}\n${t('powerMore')}`} aria-label={`${what} ${text}`} style={{ anchorName: `--power` } as React.CSSProperties}>
        <Zap size={13} aria-hidden /> {text}
      </button>
      <div id={id} popover="auto" className="power-details" role="dialog" aria-label={t('power')}><Details r={r} /></div>
    </>
  )
}
