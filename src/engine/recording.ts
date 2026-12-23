import { open, type FileHandle } from 'node:fs/promises'

const HEADER = 44
const BYTES_PER_MS = 32

/**
 * Reads a recording while it is still being written. Whatever the engine has not
 * processed yet waits on disk, not in memory, and is still there after a crash.
 */
export class RecordingReader {
  private pos: number

  private constructor(
    private readonly fh: FileHandle,
    startMs: number
  ) {
    this.pos = HEADER + Math.round(startMs * 16) * 2
  }

  static async open(path: string, startMs: number): Promise<RecordingReader> {
    return new RecordingReader(await open(path, 'r'), startMs)
  }

  /** Position in the recording up to which audio has been read. */
  get posMs(): number {
    return (this.pos - HEADER) / BYTES_PER_MS
  }

  async endMs(): Promise<number> {
    return Math.max(0, (await this.fh.stat()).size - HEADER) / BYTES_PER_MS
  }

  /** Next block of audio; empty when everything written so far has been read. */
  async next(maxMs: number): Promise<Int16Array> {
    const pcm = await this.read(this.pos, maxMs * BYTES_PER_MS)
    this.pos += pcm.byteLength
    return pcm
  }

  async slice(t0Ms: number, t1Ms: number): Promise<Float32Array> {
    const from = Math.max(0, Math.round(t0Ms * 16))
    const pcm = await this.read(HEADER + from * 2, Math.max(0, Math.round(t1Ms * 16) - from) * 2)
    return toFloat(pcm)
  }

  close(): Promise<void> {
    return this.fh.close()
  }

  private async read(at: number, bytes: number): Promise<Int16Array> {
    const b = Buffer.alloc(bytes & ~1)
    let got = 0
    while (got < b.length) {
      const { bytesRead } = await this.fh.read(b, got, b.length - got, at + got)
      if (!bytesRead) break
      got += bytesRead
    }
    return new Int16Array(b.buffer, b.byteOffset, got >> 1)
  }
}

export function toFloat(pcm: Int16Array): Float32Array {
  const f = new Float32Array(pcm.length)
  for (let i = 0; i < f.length; i++) f[i] = pcm[i] / 32768
  return f
}
