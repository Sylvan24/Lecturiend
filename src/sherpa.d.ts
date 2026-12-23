/** The part of sherpa-onnx-node in use; the package has no type declarations. */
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
