/** Graphics adapter as reported by Windows for the whole system. */
export interface Adapter {
  name: string
  /** PCI address such as "01:00.0", if Windows reports one. */
  pci?: string
  total: number
  /** Memory used by all programs, or a negative value if unknown. */
  used: number
}

/** Bus, device and function of a PCI address; the domain is omitted, because Windows does not report it. */
const address = (id: string | null | undefined): string | null => /([0-9a-f]{1,2}:[0-9a-f]{1,2}\.[0-7])$/i.exec(id ?? '')?.[1].toLowerCase().padStart(7, '0') ?? null

/**
 * Finds the adapter that runs the models. Names are only a fallback: they may differ between drivers, and two identical
 * cards have the same one. An ambiguous result is null instead of a guess.
 */
export function matchAdapter(all: Adapter[], gpu: { name: string; pci: string | null; memoryTotal: number }): Adapter | null {
  const pci = address(gpu.pci)
  const same = pci ? all.filter((a) => address(a.pci) === pci) : []
  if (same.length === 1) return same[0]
  const named = all.filter((a) => a.name === gpu.name)
  if (named.length === 1) return named[0]
  // The same card may be listed under another name. Both libraries report its memory within a few percent.
  const sized = all.filter((a) => Math.abs(a.total - gpu.memoryTotal) < gpu.memoryTotal * 0.05)
  return !named.length && sized.length === 1 ? sized[0] : null
}

/** Free memory in MiB, or null if it is unknown. */
export function freeMiB(all: Adapter[], gpu: { name: string; pci: string | null; memoryTotal: number }): number | null {
  const a = matchAdapter(all, gpu)
  return a && Number.isFinite(a.used) && a.used >= 0 && a.total > 0 ? Math.max(0, a.total - a.used) / 1048576 : null
}
