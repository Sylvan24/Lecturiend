import type { EngineError } from './engine'

/** An NVIDIA card as reported by its driver, independent of any other component. */
export interface CudaCard {
  name: string
  uuid: string
  pci: string
  /** Compute capability, such as "8.9". */
  capability: string
  memory: number
  integrated: boolean
}

export interface CudaDriver {
  /** Highest CUDA version supported by the driver, such as 13000 for 13.0. Null without an NVIDIA driver. */
  driver: number | null
  devices: CudaCard[]
}

/** Reason why the computer cannot use the CUDA component. */
export type CudaObstacle = 'card' | 'capability' | 'driver'

export interface CudaDownload {
  /** `missing`: no component has been published for the engine in use. */
  state: 'idle' | 'checking' | 'missing' | 'available' | 'downloading' | 'verifying' | 'error'
  version?: string
  size?: number
  /** Downloaded share, 0 to 1. */
  progress?: number
  error?: EngineError
}

export interface CudaStatus {
  /** Name of the card that would use the component, or null without an NVIDIA card. */
  card: string | null
  obstacle: CudaObstacle | null
  /** Installed version, even if it does not match the engine in use. */
  installed: string | null
  /** The component matches the engine in use and has been tested on this computer. */
  active: boolean
  /** Turned off after failures. It is tried again with another driver or version, or at the request of the user. */
  failed: boolean
  download: CudaDownload
}

/** Paths of the two ggml libraries. Speech recognition and translation use different versions of ggml. */
export interface CudaLibraries {
  speech: string
  llama: string
}

/**
 * Requirements of the published components, which allow an answer before anything is downloaded. RTX 20, 30 and 50 are compiled
 * for; RTX 40 (8.9) runs the code for RTX 30 at the same speed.
 */
export const CUDA_DRIVER = 13000
export const CUDA_CAPABILITIES = ['7.5', '8.6', '12.0']

const parts = (c: string): [number, number] => {
  const [major, minor] = c.split('.').map(Number)
  return [major, minor]
}

/** Compiled code runs on cards of the same major version whose minor version is at least that of the code. */
export const runsOn = (card: string, compiled: string[]): boolean => {
  const [major, minor] = parts(card)
  return compiled.some((c) => parts(c)[0] === major && parts(c)[1] <= minor)
}

export function obstacleOf(d: CudaDriver, need: { driver: number; capabilities: string[] } = { driver: CUDA_DRIVER, capabilities: CUDA_CAPABILITIES }): CudaObstacle | null {
  const cards = d.devices.filter((c) => !c.integrated)
  if (!cards.length) return 'card'
  if (!cards.some((c) => runsOn(c.capability, need.capabilities))) return 'capability'
  return (d.driver ?? 0) < need.driver ? 'driver' : null
}
