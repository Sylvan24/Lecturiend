import { Zap } from 'lucide-react'
import { Fragment, useId } from 'react'
import { accelerationLabel, type Acceleration } from '../../shared/acceleration'
import { headline, type PowerReading } from '../../shared/power'
import { useStore, useT } from './store'

/** Small values are below the accuracy of the counters and must not appear as an exact zero. */
export const watts = (w: number): string => (w < 1 ? '< 1 W' : `${w < 100 ? w.toFixed(1) : Math.round(w)} W`)

function Details({ r }: { r: PowerReading }) {
  const t = useT()
  const missing = t(r.state === 'measuring' ? 'powerMeasuring' : 'powerUnsupported')
  const partial = r.covers.length === 1 ? t(r.covers[0] === 'cpu' ? 'powerOnlyCpu' : 'powerOnlyGpu') : ''
  const estimate = (w: number | null): string => (w !== null ? `≈ ${watts(w)}` : t(!r.session ? 'powerAfterStart' : r.baselineW === null ? 'powerNoBaseline' : 'powerMeasuring'))
  return (
    <>
      <dl>
        <dt>{t('powerExtra')}{partial}</dt><dd>{estimate(r.extraW)}</dd>
        <dt>{t('powerCpu')}</dt><dd>{r.cpuW !== null ? watts(r.cpuW) : missing}</dd>
        <dt>{t('powerGpu')}</dt><dd>{r.gpuW !== null ? watts(r.gpuW) : t('powerNoCard')}</dd>
        {r.batteryW !== null && <><dt>{t('powerBattery')}</dt><dd>{watts(r.batteryW)}</dd></>}
        {r.session && (r.baselineW !== null || r.sessionW !== null) && (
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

/** Models with the hardware they run on, as determined from the loaded libraries. */
function Hardware({ a }: { a: Acceleration }) {
  const t = useT()
  return (
    <dl>
      <dt>{t('hwEngine')}</dt><dd>{a.engine}</dd>
      {a.models.map((m) => (
        <Fragment key={m.role}>
          <dt>{t(`hw-${m.role}`)}</dt>
          <dd>
            {[m.card ? 'GPU' : 'CPU', m.via ?? t('hwUnknown')].join(' · ')}
            <small>{m.card ?? [t('hwThreads', { n: m.reading ? `${m.threads}/${m.reading}` : m.threads }), m.kernels ? t('hwKernels') : ''].filter(Boolean).join(t('comma'))}</small>
          </dd>
        </Fragment>
      ))}
    </dl>
  )
}

/** Hardware in use and power consumption in the title bar, with details on demand. */
export function PowerBadge() {
  const t = useT()
  const reading = useStore((s) => s.power)
  const on = useStore((s) => s.settings.power)
  const a = useStore((s) => s.acceleration)
  const id = useId()
  const r = on && reading && !(reading.state === 'unsupported' && reading.batteryW === null) ? reading : null
  if (!r && !a) return null
  const { label, watts: w } = r ? headline(r) : { label: null, watts: null }
  const text = w === null ? '…' : `${label === 'powerExtra' ? '≈ ' : ''}${watts(w)}`
  const used = a && accelerationLabel(a)
  const what = label && t(label)
  return (
    <>
      <button
        className="power" popoverTarget={id} title={[used && t('hwInUse'), what, t('powerMore')].filter(Boolean).join('\n')}
        aria-label={[used, what && `${what} ${text}`].filter(Boolean).join(', ')} style={{ anchorName: `--power` } as React.CSSProperties}
      >
        {used && <span className="used">{used}</span>}
        {r && <><Zap size={13} aria-hidden /> {text}</>}
      </button>
      <div id={id} popover="auto" className="power-details" role="dialog" aria-label={t(a ? 'hwInUse' : 'power')}>
        {a && <><h3>{t('hwInUse')}</h3><Hardware a={a} /></>}
        {a && r && <h3>{t('power')}</h3>}
        {r && <Details r={r} />}
      </div>
    </>
  )
}
