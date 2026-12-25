import { createRequire } from 'node:module'

type Extractor = import('sherpa-onnx-node').SpeakerEmbeddingExtractor

/**
 * Similarity above which two samples belong to the same person. For 16 samples from five meetings (far-field
 * microphone), the same person scored 0.71 to 0.82 across meetings, and different people never exceeded 0.50.
 */
export const SAME_VOICE = 0.6
/** Similarity below which two voices are certainly different. */
export const OTHER_VOICE = 0.3

/** Converts a speech sample into an embedding that is similar for the same voice. */
export class Voiceprint {
  private readonly extractor: Extractor

  constructor(model: string) {
    const { SpeakerEmbeddingExtractor } = createRequire(import.meta.url)('sherpa-onnx-node') as typeof import('sherpa-onnx-node')
    this.extractor = new SpeakerEmbeddingExtractor({ model, numThreads: 2, debug: false })
  }

  /** Synchronous; takes about 50 ms per second of audio on one core. */
  embed(pcm: Float32Array): Float32Array {
    // The library terminates the process if the input is too short.
    if (pcm.length < 8000) throw new Error('voice sample too short')
    const s = this.extractor.createStream()
    s.acceptWaveform({ sampleRate: 16000, samples: pcm })
    s.inputFinished()
    // Electron does not permit buffers backed by external memory.
    const v = this.extractor.compute(s, false)
    const n = Math.hypot(...v) || 1
    return v.map((x) => x / n)
  }
}

export const similarity = (a: Float32Array, b: Float32Array): number => a.reduce((n, x, i) => n + x * b[i], 0)
