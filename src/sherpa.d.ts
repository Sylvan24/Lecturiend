/** Type declarations for the used subset of sherpa-onnx-node, which does not provide its own. */
declare module 'sherpa-onnx-node' {
  interface Stream {
    acceptWaveform(a: { sampleRate: number; samples: Float32Array }): void
    inputFinished(): void
  }
  export class SpeakerEmbeddingExtractor {
    constructor(config: { model: string; numThreads?: number; debug?: boolean })
    createStream(): Stream
    compute(s: Stream, enableExternalBuffer?: boolean): Float32Array
  }
}
