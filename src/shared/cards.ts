import type { Backend, Device, GpuInfo } from './types'

/** Device as listed by the speech library. A card appears once for each interface through which it can be used. */
export interface ListedDevice {
  type: string
  kind: string
  name: string
  description: string
  pci: string | null
  uuid: string | null
  memoryTotal: number
  memoryFree: number
}

/** Preferred interface first. */
const INTERFACES: Backend[] = ['cuda', 'vulkan']

/**
 * Combines the entries of each physical card. Both interfaces report the same ID for a card, and different ones for two cards
 * of the same model. Dedicated cards come first, the largest one at the beginning.
 */
export function cardsOf(devices: ListedDevice[]): GpuInfo[] {
  const cards = new Map<string, GpuInfo>()
  for (const backend of INTERFACES) {
    for (const d of devices) {
      if (d.kind !== backend || (d.type !== 'gpu' && d.type !== 'igpu')) continue
      // Without any identification, entries are never combined.
      const id = d.uuid ?? d.pci ?? `${d.kind} ${d.name}`
      const known = cards.get(id)
      if (known) known.interfaces.push({ backend, device: d.name })
      else {
        cards.set(id, {
          name: d.description, id, pci: d.pci, memoryTotal: d.memoryTotal, memoryFree: d.memoryFree, integrated: d.type === 'igpu',
          interfaces: [{ backend, device: d.name }]
        })
      }
    }
  }
  return [...cards.values()].sort((a, b) => Number(a.integrated) - Number(b.integrated) || b.memoryTotal - a.memoryTotal)
}

export const supports = (g: GpuInfo, backend: Backend): boolean => g.interfaces.some((i) => i.backend === backend)

/** The card as the translator identifies it. `library` provides CUDA, which is not part of the engine. */
export function translatorDevice(g: GpuInfo | null, preferred: Backend, library: string | null): { name: string; backend: Backend; pci: string | null; library: string | null } | null {
  const by = g?.interfaces.find((i) => i.backend === preferred) ?? g?.interfaces[0]
  return by ? { name: by.device, backend: by.backend, pci: g!.pci, library } : null
}

/** The card through the preferred interface, or through another one that it offers. */
export function deviceOn(g: GpuInfo | null, preferred: Backend): Device | null {
  if (!g?.interfaces.length) return null
  return { card: g.id, backend: supports(g, preferred) ? preferred : g.interfaces[0].backend }
}
