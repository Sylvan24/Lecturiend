import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { compareVersions } from '../shared/version.ts'

/** Tag prefix of engine releases. Application releases use "v". */
export const ENGINE_TAG = 'engine-v'
export const MANIFEST = 'engine-manifest.json'
export const SIGNATURE = 'engine-manifest.sig'

export interface EngineFile {
  path: string
  size: number
  sha256: string
}

/** Description of an engine bundle. The detached signature covers the exact bytes of this file. */
export interface EngineManifest {
  engineVersion: string
  engineApiVersion: number
  platform: string
  architecture: string
  /** Range of application versions, both ends included. */
  minimumAppVersion: string
  maximumAppVersion: string | null
  supportedBackends: string[]
  supportedModelFormats: string[]
  /** `speechInterface` identifies the C interface of the speech library, which the application's binding must match. */
  requiredRuntime: { windows: string; speechInterface: string }
  components: Record<string, string>
  assetName: string
  size: number
  sha256: string
  files: EngineFile[]
  releaseNotes: { zh: string; en: string }
  publishedAt: string
  signature: { algorithm: string; keyId: string }
}

/** Limits that exclude defective or hostile manifests before anything is written to disk. */
const MAX_FILES = 200
export const MAX_ASSET = 400e6
export const MAX_CONTENT = 1.2e9

/** Files without which an engine cannot work. */
export const REQUIRED = ['llama/lecturiend-translate.exe', 'llama/llama-server.exe', 'llama/llama.dll', 'llama/ggml.dll', 'speech/transcribe.dll', 'speech/ggml.dll', 'licenses/THIRD_PARTY_NOTICES.txt']

const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[\da-z]+(?:\.[\da-z]+)*)?$/
const SHA = /^[\da-f]{64}$/
const PART = /^[\w+-][\w.+-]{0,99}$/
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i

/** Whether a relative path is safe on Windows: no parent folders, drives, streams, device names or trailing periods. */
export const safePath = (p: string): boolean =>
  p.split('/').length <= 4 && p.split('/').every((x) => PART.test(x) && !x.endsWith('.') && !DEVICE.test(x))

export const keyOf = (base64: string): KeyObject => createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' })
export const keyId = (base64: string): string => createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex').slice(0, 16)

const text = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const list = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every((x) => text(x))
const bytes = (v: unknown, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max

/** Validates the structure of a manifest. Throws on any deviation. */
export function parseManifest(data: Buffer): EngineManifest {
  const m = JSON.parse(data.toString('utf8')) as EngineManifest
  const files = Array.isArray(m?.files) ? m.files : []
  const names = files.map((f) => String(f?.path).toLowerCase())
  const valid =
    VERSION.test(m.engineVersion) &&
    Number.isSafeInteger(m.engineApiVersion) &&
    text(m.platform) &&
    text(m.architecture) &&
    VERSION.test(m.minimumAppVersion) &&
    (m.maximumAppVersion === null || VERSION.test(m.maximumAppVersion)) &&
    list(m.supportedBackends) &&
    list(m.supportedModelFormats) &&
    text(m.requiredRuntime?.windows) &&
    text(m.requiredRuntime?.speechInterface) &&
    PART.test(m.assetName) && m.assetName.endsWith('.zip') &&
    bytes(m.size, MAX_ASSET) &&
    SHA.test(m.sha256) &&
    text(m.releaseNotes?.zh, 4000) &&
    text(m.releaseNotes?.en, 4000) &&
    m.signature?.algorithm === 'ed25519' &&
    files.length > 0 && files.length <= MAX_FILES &&
    files.every((f) => typeof f?.path === 'string' && safePath(f.path) && bytes(f.size, MAX_CONTENT) && SHA.test(f.sha256)) &&
    new Set(names).size === names.length &&
    files.reduce((a, f) => a + f.size, 0) <= MAX_CONTENT &&
    REQUIRED.every((r) => names.includes(r.toLowerCase()))
  if (!valid) throw new Error('invalid manifest')
  return m
}

/** Description of an installer of the application. */
export interface AppManifest {
  kind: 'lecturiend-app'
  version: string
  platform: string
  architecture: string
  /** Oldest version that can install this one directly, and oldest version of Windows. */
  minimumVersion: string
  windows: string
  assetName: string
  size: number
  sha256: string
  /** Space required by the installed files. */
  installedSize: number
  releaseNotes: { zh: string; en: string }
  publishedAt: string
  signature: { algorithm: string; keyId: string }
}

export const APP_TAG = 'v'
export const APP_MANIFEST = 'app-manifest.json'
export const APP_SIGNATURE = 'app-manifest.sig'
export const MAX_INSTALLER = 1e9

/**
 * The bytes covered by the signature of an application manifest. The prefix separates its purpose from that of engine
 * manifests: a signature for one of them is never valid for the other, although both use the same key.
 */
export const appPayload = (raw: Buffer): Buffer => Buffer.concat([Buffer.from('lecturiend-app-update-v1\0'), raw])

/** Validates the structure of an application manifest. Throws on any deviation. */
export function parseAppManifest(data: Buffer): AppManifest {
  const m = JSON.parse(data.toString('utf8')) as AppManifest
  const valid =
    m?.kind === 'lecturiend-app' &&
    VERSION.test(m.version) &&
    text(m.platform) &&
    text(m.architecture) &&
    VERSION.test(m.minimumVersion) &&
    text(m.windows) &&
    PART.test(m.assetName) && m.assetName.endsWith('.exe') && safePath(m.assetName) &&
    bytes(m.size, MAX_INSTALLER) && m.size > 0 &&
    SHA.test(m.sha256) &&
    bytes(m.installedSize, 10 * MAX_INSTALLER) &&
    text(m.releaseNotes?.zh, 4000) &&
    text(m.releaseNotes?.en, 4000) &&
    m.signature?.algorithm === 'ed25519'
  if (!valid) throw new Error('invalid manifest')
  return m
}

/**
 * Description of the optional CUDA libraries. ggml has no stable binary interface, so they work only with the ggml
 * libraries for which they were built. `requires` names those by checksum; any engine that contains them is suitable.
 */
export interface CudaManifest {
  kind: 'lecturiend-cuda'
  version: string
  /** Version of the layout of the package and of the way it is loaded. */
  interfaceVersion: number
  platform: string
  architecture: string
  requires: { path: string; sha256: string }[]
  /** Oldest suitable driver, as the CUDA version reported by cuDriverGetVersion, such as 13000. */
  minimumDriver: number
  /** Compute capabilities for which compiled code is included. Each also covers later ones of the same major version. */
  capabilities: string[]
  assetName: string
  size: number
  sha256: string
  files: EngineFile[]
  publishedAt: string
  signature: { algorithm: string; keyId: string }
}

export const CUDA_INTERFACE = 1
export const CUDA_MANIFEST = 'cuda-manifest.json'
export const CUDA_SIGNATURE = 'cuda-manifest.sig'
export const CUDA_LIBRARIES = { speech: 'speech/ggml-cuda.dll', llama: 'llama/ggml-cuda.dll' }

/** The bytes covered by the signature. As for the application, the prefix restricts it to this purpose. */
export const cudaPayload = (raw: Buffer): Buffer => Buffer.concat([Buffer.from('lecturiend-cuda-v1\0'), raw])

/** Validates the structure of the description of the CUDA libraries. Throws on any deviation. */
export function parseCudaManifest(data: Buffer): CudaManifest {
  const m = JSON.parse(data.toString('utf8')) as CudaManifest
  const files = Array.isArray(m?.files) ? m.files : []
  const names = files.map((f) => String(f?.path).toLowerCase())
  const valid =
    m?.kind === 'lecturiend-cuda' &&
    VERSION.test(m.version) &&
    Number.isSafeInteger(m.interfaceVersion) &&
    text(m.platform) &&
    text(m.architecture) &&
    Array.isArray(m.requires) && m.requires.length > 0 && m.requires.length <= 20 &&
    m.requires.every((r) => typeof r?.path === 'string' && safePath(r.path) && SHA.test(r.sha256)) &&
    Number.isSafeInteger(m.minimumDriver) && m.minimumDriver > 0 &&
    list(m.capabilities) && m.capabilities.every((c) => /^\d{1,2}\.\d$/.test(c)) &&
    PART.test(m.assetName) && m.assetName.endsWith('.zip') && safePath(m.assetName) &&
    bytes(m.size, MAX_ASSET) &&
    SHA.test(m.sha256) &&
    m.signature?.algorithm === 'ed25519' &&
    files.length > 0 && files.length <= MAX_FILES &&
    files.every((f) => typeof f?.path === 'string' && safePath(f.path) && bytes(f.size, MAX_CONTENT) && SHA.test(f.sha256)) &&
    new Set(names).size === names.length &&
    files.reduce((a, f) => a + f.size, 0) <= MAX_CONTENT &&
    Object.values(CUDA_LIBRARIES).every((r) => names.includes(r))
  if (!valid) throw new Error('invalid manifest')
  return m
}

/** Whether one of the trusted keys has signed exactly these bytes. */
export function signedBy(data: Buffer, signature: string, keys: string[]): boolean {
  const s = Buffer.from(signature.trim(), 'base64')
  return s.length === 64 && keys.some((k) => verify(null, data, keyOf(k), s))
}

export interface Host {
  appVersion: string
  api: number
  platform: string
  architecture: string
  windows: string
  speechInterface: string
}

/** Reason why an engine cannot run in this application, or null if it can. */
export function incompatibility(m: EngineManifest, h: Host): string | null {
  if (m.platform !== h.platform || m.architecture !== h.architecture) return 'platform'
  if (m.engineApiVersion !== h.api) return 'interface'
  if (compareVersions(h.appVersion, m.minimumAppVersion) < 0) return 'application too old'
  if (m.maximumAppVersion && compareVersions(h.appVersion, m.maximumAppVersion) > 0) return 'application too new'
  if (m.requiredRuntime.speechInterface !== h.speechInterface) return 'speech interface'
  if (compareVersions(h.windows, m.requiredRuntime.windows) < 0) return 'windows'
  if (!m.supportedModelFormats.includes('gguf')) return 'model format'
  // Every computer needs the processor backend, at least as a fallback.
  if (!m.supportedBackends.includes('cpu')) return 'backend'
  return null
}
