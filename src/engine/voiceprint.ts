import { createRequire } from 'node:module'

type Extractor = import('sherpa-onnx-node').SpeakerEmbeddingExtractor

/**
 * Two samples above this similarity are one person. On 16 samples from five
 * meetings (far microphone) the same person scored 0.71 to 0.82 in another
 * meeting, and different people never more than 0.50.
 */
export const SAME_VOICE = 0.6
/** Below this the voices certainly differ. */
export const OTHER_VOICE = 0.3

/** Turns a speech sample into a vector that is similar for the same voice. */
export class Voiceprint {
  private readonly extractor: Extractor

  constructor(model: string) {
    const { SpeakerEmbeddingExtractor } = createRequire(import.meta.url)('sherpa-onnx-node') as typeof import('sherpa-onnx-node')
    this.extractor = new SpeakerEmbeddingExtractor({ model, numThreads: 2, debug: false })
  }

  /** Takes about 50 ms per second of sound on one core, and blocks meanwhile. */
  embed(pcm: Float32Array): Float32Array {
    // The library ends the whole process when there is nothing to compute.
    if (pcm.length < 8000) throw new Error('voice sample too short')
    const s = this.extractor.createStream()
    s.acceptWaveform({ sampleRate: 16000, samples: pcm })
    s.inputFinished()
    // Electron does not allow buffers that live outside its own memory.
    const v = this.extractor.compute(s, false)
    const n = Math.hypot(...v) || 1
    return v.map((x) => x / n)
  }
}

export const similarity = (a: Float32Array, b: Float32Array): number => a.reduce((n, x, i) => n + x * b[i], 0)
