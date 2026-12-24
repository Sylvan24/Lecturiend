import type { TierId } from './types'

export interface ModelSpec {
  id: string
  name: string
  role: 'vad' | 'stream' | 'refine' | 'mt' | 'diar' | 'voice'
  repo: string
  revision: string
  file: string
  bytes: number
  sha256: string
  license: string
}

/** Every file is pinned to a commit and a SHA-256, so a download is reproducible. */
export const MODELS: ModelSpec[] = [
  {
    id: 'vad',
    name: 'Silero VAD 6.2',
    role: 'vad',
    repo: 'handy-computer/silero-vad-v6.2-gguf',
    revision: 'a9b2d61c20ae4ddf3644edb34969e8185a485448',
    file: 'silero-vad-v6.2-F32.gguf',
    bytes: 1241056,
    sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
    license: 'MIT'
  },
  {
    id: 'stream',
    name: 'Nemotron 3.5 ASR Streaming 0.6B',
    role: 'stream',
    repo: 'handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf',
    revision: '53ce288f69326b415aeef030cfcb02a08a8096dd',
    file: 'nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf',
    bytes: 751094240,
    sha256: 'b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c',
    license: 'OpenMDW-1.1'
  },
  {
    id: 'refine',
    name: 'Cohere Transcribe 2.0',
    role: 'refine',
    repo: 'handy-computer/cohere-transcribe-2.0-gguf',
    revision: 'c5ee570b152bafdede71a08da15a10526d889209',
    file: 'cohere-transcribe-2.0-Q5_K_M.gguf',
    bytes: 1660023168,
    sha256: 'dc4636fdfaee6f073eedc9f596277571b0d8ae978d5cb350aea1b68f9b1d6c72',
    license: 'Apache-2.0'
  },
  {
    // Same family, a quarter of the size and 3.4 times as fast on a processor, for one point more word errors.
    id: 'refine-n',
    name: 'Cohere Transcribe 2.0 nano',
    role: 'refine',
    repo: 'handy-computer/cohere-transcribe-2.0-nano-gguf',
    revision: 'e964315c3683c5c767418452ccce0819f455ac11',
    file: 'cohere-transcribe-2.0-nano-Q5_K_M.gguf',
    bytes: 385788960,
    sha256: 'b4777c482d026ef4f9b9df26692e41abf0a214cf4324ebbee86756e97c16286f',
    license: 'Apache-2.0'
  },
  {
    // For Chinese: a quarter to a third fewer wrong characters than the models above when people are far from the microphone.
    id: 'refine-l',
    name: 'Qwen3-ASR 1.7B',
    role: 'refine',
    repo: 'handy-computer/Qwen3-ASR-1.7B-gguf',
    revision: '0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f',
    file: 'Qwen3-ASR-1.7B-Q8_0.gguf',
    bytes: 2185030624,
    sha256: '9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7',
    license: 'Apache-2.0'
  },
  {
    id: 'refine-s',
    name: 'Qwen3-ASR 0.6B',
    role: 'refine',
    repo: 'handy-computer/Qwen3-ASR-0.6B-gguf',
    revision: '7e7c69a577fa2725dfedbe34b5e999336e30a19b',
    file: 'Qwen3-ASR-0.6B-Q8_0.gguf',
    bytes: 850423456,
    sha256: 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8',
    license: 'Apache-2.0'
  },
  {
    id: 'mt-l',
    name: 'Hy-MT3 7B',
    role: 'mt',
    repo: 'tencent/Hy-MT3-7B-GGUF',
    revision: '4447cb3fa166b0a9b7219fe942a7fa979ac46423',
    file: 'Hy-MT3-7B-Q4_K_M.gguf',
    bytes: 5145531232,
    sha256: 'e08a5098918c6615e1a84fbe714637237bfdc832e17761bdde4bb65878eb17c9',
    license: 'Apache-2.0'
  },
  {
    id: 'mt-m',
    name: 'Hy-MT3 1.8B (Q8)',
    role: 'mt',
    repo: 'tencent/Hy-MT3-1.8B-GGUF',
    revision: '02969629feae5b30a9c084179517a5de188f8862',
    file: 'Hy-MT3-1.8B-Q8_0.gguf',
    bytes: 1908528448,
    sha256: '03e246991a57d31fe01ac203331e032eabd327ffd0098e570411b811f6119af8',
    license: 'Apache-2.0'
  },
  {
    id: 'mt-s',
    name: 'Hy-MT3 1.8B (Q4)',
    role: 'mt',
    repo: 'tencent/Hy-MT3-1.8B-GGUF',
    revision: '02969629feae5b30a9c084179517a5de188f8862',
    file: 'Hy-MT3-1.8B-Q4_K_M.gguf',
    bytes: 1348432160,
    sha256: 'bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942',
    license: 'Apache-2.0'
  },
  {
    id: 'diar',
    name: 'Nemotron 3 Diarization',
    role: 'diar',
    repo: 'handy-computer/Nemotron-3-Diarization-gguf',
    revision: 'dfb4385f5adcd8a108821404b787dbf3835b4590',
    file: 'Nemotron-3-Diarization-Q8_0.gguf',
    bytes: 108664384,
    sha256: '8bb6dbb3de10c94f2b413e83e0219f6a7c4a86e3a9be3074e2b46e17b9770028',
    license: 'OpenMDW-1.1'
  },
  {
    id: 'voice',
    name: '3D-Speaker CAM++',
    role: 'voice',
    repo: 'csukuangfj/speaker-embedding-models',
    revision: '7829dca2f727a909e19d85983779c16db91a8f98',
    file: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
    bytes: 28281165,
    sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b',
    license: 'Apache-2.0'
  }
]

export interface Tier {
  id: TierId
  models: { vad: string; stream: string; refine: string; mt: string; diar: string; voice: string }
  gpu: boolean
  liveTranslation: boolean
  /** Dedicated video memory needed, in MiB, including working buffers. */
  minVramMiB: number
  /** The same without the second recognition pass. */
  leanVramMiB: number
}

export const TIERS: Record<TierId, Tier> = {
  quality: {
    id: 'quality',
    models: { vad: 'vad', stream: 'stream', refine: 'refine', mt: 'mt-l', diar: 'diar', voice: 'voice' },
    gpu: true,
    liveTranslation: true,
    minVramMiB: 9600,
    leanVramMiB: 7800
  },
  balanced: {
    id: 'balanced',
    models: { vad: 'vad', stream: 'stream', refine: 'refine', mt: 'mt-m', diar: 'diar', voice: 'voice' },
    gpu: true,
    liveTranslation: true,
    minVramMiB: 6200,
    leanVramMiB: 4400
  },
  light: {
    id: 'light',
    models: { vad: 'vad', stream: 'stream', refine: 'refine-n', mt: 'mt-s', diar: 'diar', voice: 'voice' },
    gpu: true,
    liveTranslation: true,
    minVramMiB: 5500,
    leanVramMiB: 3400
  },
  cpu: {
    id: 'cpu',
    models: { vad: 'vad', stream: 'stream', refine: 'refine-n', mt: 'mt-s', diar: 'diar', voice: 'voice' },
    gpu: false,
    liveTranslation: true,
    minVramMiB: 0,
    leanVramMiB: 0
  }
}

export const model = (id: string): ModelSpec => {
  const m = MODELS.find((x) => x.id === id)
  if (!m) throw new Error(`unknown model ${id}`)
  return m
}

/**
 * The second pass for Chinese. In English the Cohere models are better, in Chinese meetings these are
 * (RESEARCH.md, 25). They do not know when a word was said, so files need a Cohere model as well.
 */
export const REFINE_ZH: Record<TierId, string> = { quality: 'refine-l', balanced: 'refine-l', light: 'refine-s', cpu: 'refine-s' }

/** Models a session can do without. */
export const isOptional = (m: ModelSpec): boolean => m.role === 'diar' || m.role === 'voice' || m.role === 'refine'

/**
 * Which second-pass model to use of those on disk. Nobody waits for a file, so there accuracy decides;
 * live, the tier decides. Models of earlier versions are better than none.
 */
export function pickRefiner(tier: TierId, batch: boolean, installed: (id: string) => boolean, srcLang = 'en'): string | undefined {
  const order = [batch ? 'refine' : TIERS[tier].models.refine, 'refine', 'refine-n', 'refine-l', 'refine-s']
  // Live on a processor it would double the wait for the final text, from 1.4 to 3.1 s.
  if (srcLang === 'zh' && !batch && TIERS[tier].gpu) order.unshift(REFINE_ZH[tier])
  // With a second model for the words, the first one only has to time them.
  if (batch && pickWording(tier, installed, srcLang)) order.unshift('refine-n')
  return order.find(installed)
}

/** Live Chinese on a processor: the slower, better model for the sentences on which the two quick ones disagree. */
export const pickJudge = (installed: (id: string) => boolean, srcLang: string): string | undefined =>
  srcLang === 'zh' ? [REFINE_ZH.cpu].find(installed) : undefined

/** For files in Chinese: the model whose words are used, with the times of the one above. */
export function pickWording(tier: TierId, installed: (id: string) => boolean, srcLang: string): string | undefined {
  if (srcLang !== 'zh' || !['refine', 'refine-n'].some(installed)) return undefined
  return (TIERS[tier].gpu ? ['refine-l', 'refine-s'] : ['refine-s']).find(installed)
}

export const tierModels = (t: TierId, srcLang = 'en'): ModelSpec[] =>
  [...Object.values(TIERS[t].models), ...(srcLang === 'zh' ? [REFINE_ZH[t]] : [])].map(model)

/**
 * The 7B translator scored no better than the 1.8B one on our lecture test set,
 * took twice as long and 3 GB more. With 12 GB of video memory, that headroom is
 * worth more to whatever else is running, so "automatic" asks for more than the
 * tier strictly needs.
 */
const AUTO_QUALITY_MIB = 15000

/** Pick a tier from the largest dedicated GPU. Integrated GPUs share slow memory, so they use the CPU tier. */
export function recommendTier(dedicatedVramMiB: number): TierId {
  for (const id of ['quality', 'balanced', 'light'] as const) {
    // A 4 GB card runs the light tier without its second pass, still far faster than the processor.
    const need = { quality: AUTO_QUALITY_MIB, balanced: TIERS.balanced.minVramMiB, light: TIERS.light.leanVramMiB }[id]
    if (dedicatedVramMiB >= need) return id
  }
  return 'cpu'
}

export function modelUrls(m: ModelSpec, preferMirror: boolean): string[] {
  const path = `${m.repo}/resolve/${m.revision}/${m.file}`
  const urls = [`https://huggingface.co/${path}`, `https://hf-mirror.com/${path}`]
  return preferMirror ? urls.reverse() : urls
}
