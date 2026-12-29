import type { Backend } from './types'

/** One model as loaded by the engine. */
export interface ModelUse {
  /** Description of the graphics card on which the model was loaded, or null for the processor. */
  card: string | null
  /** Interface to the card as reported by the library that loaded the model. Engines before 1.3.0 do not report it. */
  via?: Backend | null
  threads: number
}

/** Placement of the models, reported by the engine after they have been loaded. */
export interface Placement {
  stream: ModelUse | null
  refine: ModelUse | null
  translate: (ModelUse & { reading: number }) | null
  /** Processes in which the speech models and the translation model run. */
  speechPid: number
  translatePid: number | null
}

export interface ModelAcceleration {
  role: 'stream' | 'refine' | 'translate'
  card: string | null
  /** Graphics interface, or instruction set of the loaded processor library. Null if it could not be determined. */
  via: string | null
  /** The loaded library contains the kernels of Lecturiend. */
  kernels: boolean
  threads: number
  /** Threads for reading a prompt, if different. */
  reading?: number
}

export interface Acceleration {
  engine: string
  models: ModelAcceleration[]
}

/** Names of the variants in which ggml publishes its processor library. */
const VARIANTS: Record<string, string> = {
  x64: 'SSE2', sse42: 'SSE4.2', sandybridge: 'AVX', ivybridge: 'AVX', piledriver: 'AVX', haswell: 'AVX2', alderlake: 'AVX-VNNI', skylakex: 'AVX-512',
  cannonlake: 'AVX-512', cascadelake: 'AVX-512 VNNI', icelake: 'AVX-512 VNNI', cooperlake: 'AVX-512 VNNI', zen4: 'AVX-512 VNNI', sapphirerapids: 'AMX'
}

export const processorLibrary = (modules: string[]): string | null => modules.find((m) => /^ggml-cpu/i.test(m)) ?? null

export function instructionSet(modules: string[]): string | null {
  const name = processorLibrary(modules)
  return name ? (VARIANTS[/^ggml-cpu-(\w+)\.dll$/i.exec(name)?.[1].toLowerCase() ?? ''] ?? null) : null
}

const INTERFACES: Record<Backend, string> = { cuda: 'CUDA', vulkan: 'Vulkan' }

/** Only for engines that do not report the interface of a model. They can use a single one, so the loaded library identifies it. */
const graphicsInterface = (modules: string[]): string | null =>
  modules.some((m) => /^ggml-cuda/i.test(m)) ? 'CUDA' : modules.some((m) => /^ggml-vulkan/i.test(m)) ? 'Vulkan' : null

/**
 * Combines the placement of the models with the libraries that their processes have actually loaded. The result therefore
 * describes what is in use, not what the computer or the engine could support.
 *
 * @param own names of the processor libraries that contain the kernels of Lecturiend, for speech and translation
 */
export function accelerationOf(engine: string, p: Placement, loaded: { speech: string[]; translate: string[] }, own: { speech: string[]; translate: string[] }): Acceleration {
  const models: ModelAcceleration[] = []
  for (const role of ['stream', 'refine', 'translate'] as const) {
    const use = p[role]
    if (!use) continue
    const part = role === 'translate' ? 'translate' : 'speech'
    const library = processorLibrary(loaded[part])
    models.push({
      role,
      card: use.card,
      via: use.card ? (use.via ? INTERFACES[use.via] : graphicsInterface(loaded[part])) : instructionSet(loaded[part]),
      kernels: !use.card && library !== null && own[part].includes(library.toLowerCase()),
      threads: use.threads,
      ...('reading' in use && !use.card && use.reading !== use.threads && { reading: use.reading as number })
    })
  }
  return { engine, models }
}

/** Short text for the title bar: "CPU · AVX-VNNI", "GPU · CUDA", or "CPU + CUDA" if the models run on both. */
export function accelerationLabel(a: Acceleration): string {
  const cards = a.models.filter((m) => m.card)
  const all = [...new Set((cards.length ? cards : a.models).map((m) => m.via))].filter((v) => v !== null)
  // Two interfaces are both named; two instruction sets would be misleading in a short text.
  const via = cards.length || all.length === 1 ? all.join(' + ') : null
  if (cards.length && cards.length < a.models.length) return `CPU + ${via || 'GPU'}`
  return [cards.length ? 'GPU' : 'CPU', via].filter(Boolean).join(' · ')
}
