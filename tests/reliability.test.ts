import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('transcribe-cpp', () => ({}))
const spawned: (() => unknown)[] = []
vi.mock('node:child_process', async (original) => ({ ...(await original<object>()), spawn: () => spawned.shift()!() }))

const { WavWriter } = await import('../src/engine/audio')
const { Engine } = await import('../src/engine/engine')
const { Recorder } = await import('../src/engine/recorder')
const { Translator } = await import('../src/engine/translator')
const { damagedModels, Downloader } = await import('../src/main/models')
const { MODELS } = await import('../src/shared/catalog')

const dir = mkdtempSync(join(tmpdir(), 'lecturiend-rel-'))
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
afterEach(() => vi.restoreAllMocks())

describe('recording file', () => {
  it('buffers audio while the disk rejects writes and reports it once', async () => {
    const p = join(dir, 'full.wav')
    const errors: string[] = []
    const w = await WavWriter.create(p, (e) => errors.push(e.message))
    const fh = (w as unknown as { fh: fsp.FileHandle }).fh
    const write = fh.write.bind(fh) as (...a: unknown[]) => Promise<{ bytesWritten: number }>
    let refuse = 2
    // The disk rejects two writes and then accepts half of the third.
    fh.write = (async (b: Buffer, from: number, length: number, at: number) => {
      if (refuse-- > 0) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
      return write(b, from, Math.max(1, length >> 1), at)
    }) as unknown as typeof fh.write
    for (let i = 0; i < 5; i++) w.write(new Int16Array(1600).fill(i + 1))
    expect(w.durationMs).toBe(500)
    expect(await w.close()).toBe(500)
    expect(errors).toEqual(['ENOSPC'])
    const b = readFileSync(p)
    expect(b.length).toBe(44 + 16_000)
    expect(b.readUInt32LE(40)).toBe(16_000)
    expect([0, 1, 2, 3, 4].map((i) => b.readInt16LE(44 + i * 3200))).toEqual([1, 2, 3, 4, 5])
  })
  it('never truncates a recording that it cannot open', async () => {
    const p = join(dir, 'locked.wav')
    writeFileSync(p, Buffer.alloc(3244, 7))
    await fsp.chmod(p, 0o444)
    await expect(WavWriter.create(p, () => {})).rejects.toThrow()
    expect(statSync(p).size).toBe(3244)
    await fsp.chmod(p, 0o666)
  })
})

describe('recorder', () => {
  const sound = join(dir, 'sound.wav')
  writeFileSync(sound, Buffer.concat([Buffer.from('RIFF0000WAVEfmt 0000000000000000000data0000'), Buffer.alloc(32_000)]))
  const record = async (failed: { at: number; heardMs: number } | null): Promise<{ r: InstanceType<typeof Recorder>; events: { type: string; ok?: boolean; lostMs?: number }[] }> => {
    const events: { type: string; ok?: boolean; lostMs?: number }[] = []
    const r = new Recorder('', { kind: 'file', path: sound, speed: 20 }, (e) => events.push(e), failed)
    await r.open(join(dir, `rec-${Math.random()}.wav`))
    r.begin()
    await vi.waitFor(() => expect(events.some((e) => e.type === 'ended')).toBe(true))
    return { r, events }
  }
  it('ignores audio of a previous recorder when detecting a silent device', async () => {
    const path = join(dir, 'long.wav')
    writeFileSync(path, Buffer.concat([Buffer.from('RIFF0000WAVEfmt 0000000000000000000data0000'), Buffer.alloc(32_000 * 20)]))
    const events: { type: string; code?: string }[] = []
    const r = new Recorder('', { kind: 'file', path: sound, speed: 20 }, (e) => events.push(e), { at: Date.now(), heardMs: 20_000 })
    await r.open(path)
    r.begin()
    await vi.waitFor(() => expect(events.some((e) => e.type === 'ended')).toBe(true))
    await r.close()
    expect(events.some((e) => e.type === 'level')).toBe(true)
    expect(events.some((e) => e.code === 'silent-input')).toBe(false)
  })
  it('records the gap after a failure, including unwritten audio', async () => {
    const { r, events } = await record({ at: Date.now() - 4000, heardMs: 3000 })
    const gaps = events.filter((e) => e.type === 'gap')
    // The main process has reported missing audio in the meantime.
    expect(events.filter((e) => e.type === 'capture')).toEqual([{ type: 'capture', ok: true }])
    expect(gaps).toHaveLength(1)
    expect(gaps[0].lostMs).toBeGreaterThan(6900)
    expect(gaps[0].lostMs).toBeLessThan(8500)
    await r.close()
  })
  it('records a gap for system sleep but not for a pause', async () => {
    const { r, events } = await record(null)
    expect(events.filter((e) => e.type === 'gap')).toEqual([])
    r.pause()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000)
    r.suspend()
    r.wake() // paused, so no gap is reported
    r.resume()
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'ended')).toHaveLength(2))
    expect(events.filter((e) => e.type === 'gap')).toEqual([])
    r.suspend()
    clock.mockReturnValue(now + 360_000)
    r.wake()
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'ended')).toHaveLength(3))
    expect(events.filter((e) => e.type === 'gap').map((e) => e.lostMs)).toEqual([300_000])
    await r.close()
  })
  it('reports the loss and the return of audio', async () => {
    const { r, events } = await record(null)
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'capture')).toEqual([{ type: 'capture', ok: true }, { type: 'capture', ok: false }]), { timeout: 6000 })
    await r.close()
    expect(events.filter((e) => e.type === 'capture').at(-1)?.ok).toBe(true)
  }, 9000)
})

describe('translator', () => {
  /** A translation backend that responds or remains silent. */
  const program = (answers: boolean) => (): unknown => {
    const c = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null, kill: () => {} })
    const end = (code: number): void => {
      if (c.exitCode !== null) return
      c.exitCode = code
      setTimeout(() => c.emit('exit', code), 100)
    }
    c.kill = () => end(1)
    c.stdin.on('finish', () => end(0))
    const jinja = '<｜hy_User｜>'
    c.stdout.write(`OK ${Buffer.byteLength(jinja)}\n${jinja}`)
    let asked = 0
    c.stdin.on('data', (d: Buffer) => {
      const [kind, id] = d.toString().split(' ')
      if (kind !== 'Q') return
      // The first request is the warm-up.
      if (answers || !asked++) c.stdout.write(`R ${id} 0 1 1 0 0 1 6\n${asked === 1 && !answers ? '你好。' : '你好。'}`.replace(' 6\n', ` ${Buffer.byteLength('你好。')}\n`))
    })
    return c
  }
  it('replaces an unresponsive backend and repeats the request', async () => {
    writeFileSync(join(dir, 'lecturiend-translate.exe'), '')
    const restarts: string[] = []
    const t = new Translator({ helperPath: '', serverPath: join(dir, 'llama-server.exe'), modelPath: '', device: null, threads: { write: 1, read: 1 }, srcLang: 'en', tgtLang: 'zh', answerMs: 200, onRestart: (d) => restarts.push(d), onFatal: () => {} })
    spawned.push(program(false))
    await t.start()
    // The successor would be llama-server; a second mock avoids the network.
    const inner = t as unknown as { native: string | null; launch(): Promise<void> }
    const { native } = inner
    const launch = inner.launch.bind(t)
    inner.launch = () => {
      inner.native = native
      return launch()
    }
    spawned.push(program(true))
    expect(await t.translate({ text: 'Hello.', background: '', terms: [] })).toBe('你好。')
    expect(restarts).toHaveLength(1)
    expect(t.failed).toBe(false)
    t.stop()
  })
  it('falls back to the other backend if the first one ends during its first computation', async () => {
    writeFileSync(join(dir, 'lecturiend-translate.exe'), '')
    const restarts: string[] = []
    const t = new Translator({ helperPath: '', serverPath: join(dir, 'llama-server.exe'), modelPath: '', device: null, threads: { write: 1, read: 1 }, srcLang: 'en', tgtLang: 'zh', onRestart: (d) => restarts.push(d), onFatal: () => {} })
    spawned.push(() => {
      const c = program(false)() as EventEmitter & { stdin: PassThrough; kill(): void }
      c.stdin.removeAllListeners('data')
      c.stdin.on('data', (d: Buffer) => d.toString().startsWith('Q') && c.kill())
      return c
    })
    const inner = t as unknown as { native: string | null; launch(): Promise<void> }
    const launch = inner.launch.bind(t)
    let launches = 0
    inner.launch = () => {
      // The successor would be llama-server; a second mock avoids the network.
      if (++launches === 2) {
        expect(inner.native).toBeNull()
        inner.native = join(dir, 'lecturiend-translate.exe')
        spawned.push(program(true))
      }
      return launch()
    }
    await t.start()
    expect([launches, restarts.length, t.failed]).toEqual([2, 0, false])
    expect(await t.translate({ text: 'Hello.', background: '', terms: [] })).toBe('你好。')
    t.stop()
  })
})

describe('engine', () => {
  const bare = (events: { type: string; code?: string }[]): any => {
    const e = new Engine((x) => events.push(x)) as any
    e.cfg = { terms: [], liveTranslation: false, translateLater: false, eco: false, models: {}, startOffsetMs: 0 }
    e.asr = { active: false }
    e.vad = { near: false }
    e.report = () => {}
    return e
  }
  it('keeps the streaming text if the second pass fails', async () => {
    const events: { type: string; code?: string }[] = []
    const e = bare(events)
    const done: string[] = []
    e.mt = { translate: async (r: { text: string }) => (done.push(r.text), 'x') }
    e.refiner = { hear: async () => ({ text: 'x', complete: null }) }
    e.worthRefining = () => true
    e.reader = { slice: async () => { throw new Error('read failed') } }
    e.toRefine.push({ segment: { id: 1, t0: 0, t1: 9, src: 'as first heard', tgt: '', done: false }, refineFrom: 0, refined: null, endedAt: 0 })
    await e.refineLoop()
    await vi.waitFor(() => expect(done).toEqual(['as first heard']))
    expect(e.refining).toBe(false)
    expect(events.filter((x) => x.type === 'notice').map((x) => x.code)).toEqual(['refine-failed'])
  })
  it('tolerates a single failure but ends after repeated ones', async () => {
    for (const [bad, ends] of [[[2], false], [[2, 3, 4], true]] as const) {
      const events: { type: string; code?: string }[] = []
      const e = bare(events)
      let i = 0
      e.reader = { posMs: 0, endMs: async () => 0, next: async () => (++i > 6 ? ((e.finishing = true), []) : [0]) }
      e.history = { push: () => {} }
      e.process = async () => { if ((bad as readonly number[]).includes(i)) throw new Error('gpu') }
      e.closeSentence = e.untilIdle = async () => {}
      if (ends) await expect(e.follow()).rejects.toThrow('gpu')
      else await e.follow()
      expect(events.filter((x) => x.type === 'notice')).toHaveLength(1)
    }
  })
})

describe('model downloads', () => {
  const data = Buffer.from('0123456789'.repeat(1000))
  const spec = { ...MODELS[0], bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), file: 'test-model.bin' }
  const run = async (name: string, part: Buffer | null, answers: ((from: number) => Response)[]): Promise<{ ok: boolean; at: string; errors: (string | undefined)[] }> => {
    const at = join(dir, name)
    mkdirSync(at)
    if (part) writeFileSync(join(at, spec.file + '.part'), part)
    const errors: (string | undefined)[] = []
    let i = 0
    vi.stubGlobal('fetch', async (_: string, o: { headers: Record<string, string> }) => answers[Math.min(i++, answers.length - 1)](Number(/\d+/.exec(o.headers.range ?? '0')![0])))
    const ok = await new Downloader().run(at, [spec], false, (p) => p.phase === 'error' && errors.push(p.error))
    vi.unstubAllGlobals()
    return { ok, at, errors }
  }
  it('restarts if the server does not support resuming', async () => {
    const whole = (): Response => new Response(data)
    const wrong = (): Response => new Response(data, { status: 206, headers: { 'content-range': `bytes 0-${data.length - 1}/${data.length}` } })
    const never = (): Response => new Response(null, { status: 416 })
    for (const [name, answers] of [['ignores-range', [whole]], ['wrong-range', [wrong]], ['refuses-range', [never, whole]]] as const) {
      const r = await run(name, data.subarray(0, 4000), [...answers])
      expect([name, r.ok]).toEqual([name, true])
      expect(readFileSync(join(r.at, spec.file)).equals(data)).toBe(true)
    }
  })
  it('gives up if every complete file has a wrong checksum', async () => {
    let n = 0
    const r = await run('corrupt', null, [() => (n++, new Response(Buffer.alloc(data.length)))])
    expect([r.ok, n, r.errors]).toEqual([false, 3, ['checksum']])
  })
  it('resumes a partial file', async () => {
    let asked = -1
    const r = await run('resumes', data.subarray(0, 4000), [(from) => ((asked = from), new Response(data.subarray(from), { status: 206, headers: { 'content-range': `bytes ${from}-${data.length - 1}/${data.length}` } }))])
    expect([asked, r.ok]).toEqual([4000, true])
  })
  it('removes only models that are damaged on disk', async () => {
    const at = join(dir, 'damaged')
    mkdirSync(at)
    const real = join(at, MODELS[0].file)
    const other = join(at, 'mine.gguf')
    writeFileSync(real, 'broken')
    writeFileSync(other, 'not ours')
    expect(await damagedModels([real, other, join(at, 'missing')])).toBe(1)
    expect([real, other].map((p) => statSync(p, { throwIfNoEntry: false }) !== undefined)).toEqual([false, true])
  })
})
