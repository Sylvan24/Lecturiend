import { useEffect, useId, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { useStore } from './store'

/** Width of the refracting rim and maximum displacement, in px. */
const RIM = 18
const BEND = 34

/**
 * Displacement map of a rounded glass slab. The center is flat, so that text behind it is not distorted; the rim has
 * a quarter-circle cross-section and refracts according to Snell's law. The red channel stores the x offset and the
 * green channel the y offset; 128 means no displacement.
 */
function lens(w: number, h: number, radius: number): string {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  const img = g.createImageData(w, h)
  const r = Math.min(radius, w / 2, h / 2)
  const rim = Math.min(RIM, r)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Signed distance to the rounded rectangle; its gradient points towards the edge.
      const px = x + 0.5 - w / 2
      const py = y + 0.5 - h / 2
      const qx = Math.abs(px) - (w / 2 - r)
      const qy = Math.abs(py) - (h / 2 - r)
      const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
      const inside = r - out - Math.min(Math.max(qx, qy), 0)
      let nx = 0
      let ny = 0
      if (qx > 0 && qy > 0) {
        nx = (qx / out) * Math.sign(px)
        ny = (qy / out) * Math.sign(py)
      } else if (qx > qy) nx = Math.sign(px)
      else ny = Math.sign(py)
      let bend = 0
      if (inside > 0 && inside < rim) {
        const t = 1 - inside / rim
        bend = Math.min(1, Math.tan(Math.asin(t) - Math.asin(t / 1.5)) / 1.12) // 1.12: value at the outer edge
      }
      const i = (y * w + x) * 4
      img.data[i] = 128 - nx * bend * 127
      img.data[i + 1] = 128 - ny * bend * 127
      img.data[i + 2] = 128
      img.data[i + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  return c.toDataURL()
}

/** Floating panel with refraction, or a plain tint if the glass effect is disabled. */
export function Panel({ children, className = '', ...rest }: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  // The CPU tier disables the effect, because the integrated graphics are shared with Windows.
  const glass = useStore((s) => s.settings.glass && s.tier !== 'cpu')
  const id = `glass${useId().replace(/\W/g, '')}`
  const ref = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<{ w: number; h: number; url: string } | null>(null)
  useEffect(() => {
    if (!glass) return
    const el = ref.current!
    let timer: ReturnType<typeof setTimeout> | undefined
    const ro = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const w = el.offsetWidth
        const h = el.offsetHeight
        if (w && h) setMap({ w, h, url: lens(w, h, parseFloat(getComputedStyle(el).borderTopLeftRadius)) })
      }, 60)
    })
    ro.observe(el)
    return () => {
      clearTimeout(timer)
      ro.disconnect()
    }
  }, [glass])
  return (
    <div {...rest} ref={ref} className={`panel ${glass ? 'glass ' : ''}${className}`}>
      {glass && <span className="lens" aria-hidden style={{ backdropFilter: `blur(7px) ${map ? `url(#${id}) ` : ''}saturate(1.5)` }} />}
      {glass && map && (
        <svg className="defs" aria-hidden>
          <filter id={id} x="0" y="0" width={map.w} height={map.h} filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
            <feImage href={map.url} x="0" y="0" width={map.w} height={map.h} preserveAspectRatio="none" result="map" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={BEND * 2} xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </svg>
      )}
      {children}
    </div>
  )
}
