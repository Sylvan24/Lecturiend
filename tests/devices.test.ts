import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freeMiB, matchAdapter } from '../src/shared/adapter'
import type { AudioConfig } from '../src/shared/types'

/** Simulated helper process: the tests decide what each device delivers. */
class Helper extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  constructor(readonly args: string[]) {
    super()
  }
  get device(): string {
    return this.args[2] ?? ''
  }
  say(e: object): void {
    this.stderr.emit('data', Buffer.from(JSON.stringify(e) + '\n'))
  }
  sound(ms: number, value = 1000): void {
    const b = Buffer.alloc(ms * 32)
    for (let i = 0; i < b.length; i += 2) b.writeInt16LE(i % 4 ? value : -value, i)
    this.stdout.emit('data', b)
  }
  end(code: number): void {
    this.exitCode = code
    this.emit('close', code)
  }
  kill(): void {
    if (this.exitCode === null) this.end(1)
  }
}
const helpers: Helper[] = []
let listed = '[]'
vi.mock('node:child_process', async (original) => ({
  ...(await original<object>()),
  spawn: (_exe: string, args: string[]) => {
    const h = new Helper(args)
    helpers.push(h)
    return h
  },
  execFile: (_exe: string, _args: string[], _opt: object, done: (e: null, out: string) => void) => done(null, listed)
}))
const { Recorder } = await import('../src/engine/recorder')

const dir = mkdtempSync(join(tmpdir(), 'lecturiend-dev-'))
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

type Event = { type: string; code?: string; lostMs?: number; atMs?: number; ok?: boolean; quality?: string; device?: { name: string; fallback: boolean } }
let recorder: InstanceType<typeof Recorder>
let events: Event[]
const now = (): Helper => helpers.at(-1)!
const of = (type: string): Event[] => events.filter((e) => e.type === type)

async function begin(audio: AudioConfig): Promise<void> {
  events = []
  helpers.length = 0
  recorder = new Recorder('helper', audio, (e) => events.push(e as Event))
  await recorder.open(join(dir, `${Math.random()}.wav`))
  recorder.begin()
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }))
afterEach(async () => {
  vi.useRealTimers()
  await recorder?.close()
})

/** Delivers sound for a while, as a real device does. */
function play(h: Helper, ms: number, value?: number): void {
  for (let t = 0; t < ms; t += 100) {
    vi.advanceTimersByTime(100)
    h.sound(100, value)
  }
}

// These tests simulate the helper process. They verify the reaction of the recorder, not the behavior of real hardware.
describe('audio devices (simulated)', () => {
  it('reconnects after a device has been unplugged and records the exact gap once', async () => {
    await begin({ kind: 'mic', deviceId: '' })
    now().say({ event: 'started', name: 'USB microphone' })
    play(now(), 1000)
    const lost = now()
    lost.end(4)
    vi.advanceTimersByTime(500)
    expect(helpers.length).toBe(2)
    vi.advanceTimersByTime(1500)
    // Late data of the old process must not be recorded a second time.
    lost.sound(1000)
    now().say({ event: 'started', name: 'Internal microphone' })
    now().sound(100)
    play(now(), 1000)
    expect(of('gap')).toEqual([{ type: 'gap', atMs: 1000, lostMs: 2000 }])
    expect(of('device').map((e) => e.device)).toEqual([{ name: 'USB microphone', fallback: false }, { name: 'Internal microphone', fallback: false }])
    expect((recorder as unknown as { wav: { durationMs: number } }).wav.durationMs).toBe(2100)
  })
  it('uses the default device while the selected one is missing and returns to it', async () => {
    listed = '[]'
    await begin({ kind: 'mic', deviceId: 'chosen' })
    for (let i = 0; i < 3; i++) {
      expect(now().device).toBe('chosen')
      now().say({ event: 'error', code: -1 })
      now().end(3)
      vi.advanceTimersByTime(1500)
    }
    expect(now().device).toBe('')
    now().say({ event: 'started', name: 'Default' })
    play(now(), 31_000)
    expect(of('device').at(-1)!.device).toEqual({ name: 'Default', fallback: true })
    // One outage is reported once, not for every attempt.
    expect(of('notice').map((e) => e.code)).toEqual(['device-open'])
    listed = '[{"id":"chosen"}]'
    play(now(), 31_000)
    expect(now().device).toBe('chosen')
    now().say({ event: 'started', name: 'Chosen' })
    play(now(), 1000)
    expect(of('device').at(-1)!.device).toEqual({ name: 'Chosen', fallback: false })
  })
  it('interrupts a working default device ever more rarely if the selected one is listed but unusable', async () => {
    listed = '[{"id":"chosen"}]'
    await begin({ kind: 'mic', deviceId: 'chosen' })
    let attempts = 0
    for (let t = 0; t < 600_000; t += 100) {
      vi.advanceTimersByTime(100)
      const h = now()
      if (h.exitCode !== null) continue
      if (h.device) {
        attempts++
        h.end(3)
      } else h.sound(100)
    }
    // Three initial attempts, then after 30, 60, 120, 240 s.
    expect(attempts).toBeGreaterThanOrEqual(6)
    expect(attempts).toBeLessThanOrEqual(8)
  })
  it('names the causes that the user can remove', async () => {
    for (const [code, notice] of [[-6, 'device-denied'], [-19, 'device-busy'], [-1, 'device-open']] as const) {
      await begin({ kind: 'mic', deviceId: '' })
      now().say({ event: 'error', code })
      now().end(3)
      expect(of('notice')[0].code).toBe(notice)
      await recorder.close()
    }
  })
  it('replaces a device that is open but delivers nothing', async () => {
    await begin({ kind: 'loopback', deviceId: '' })
    now().say({ event: 'started', name: 'Speakers' })
    vi.advanceTimersByTime(6100)
    expect(helpers[0].exitCode).toBe(1)
    expect(of('capture').at(-1)!.ok).toBe(false)
    vi.advanceTimersByTime(600)
    expect(helpers.length).toBe(2)
    now().sound(100)
    expect(of('capture').at(-1)!.ok).toBe(true)
  })
  it('records the gap of a device change selected by the user', async () => {
    await begin({ kind: 'mic', deviceId: 'a' })
    play(now(), 1000)
    recorder.setAudio({ kind: 'mic', deviceId: 'b' })
    vi.advanceTimersByTime(1800)
    now().sound(100)
    expect(now().device).toBe('b')
    expect(of('gap')).toEqual([{ type: 'gap', atMs: 1000, lostMs: 1800 }])
  })
  it('detects a muted and a distorted microphone, but not silent playback', async () => {
    await begin({ kind: 'mic', deviceId: '' })
    play(now(), 5000)
    play(now(), 31_000, 0)
    play(now(), 1000)
    play(now(), 4000, 32_767)
    play(now(), 14_000)
    expect(of('quality').map((e) => e.quality)).toEqual(['silent', 'ok', 'clipping', 'ok'])
    await recorder.close()
    await begin({ kind: 'loopback', deviceId: '' })
    play(now(), 60_000, 0)
    expect(of('quality')).toEqual([])
  })
})

describe('graphics adapter', () => {
  const card = { name: 'RTX', pci: '0000:01:00.0', memoryTotal: 12e9 }
  it('is matched by address, then by name, then by size', () => {
    const [a, b] = [{ name: 'RTX', pci: '01:00.0', total: 12e9, used: 1e9 }, { name: 'RTX', pci: '02:00.0', total: 12e9, used: 9e9 }]
    expect(matchAdapter([b, a], card)).toBe(a)
    expect(matchAdapter([{ ...a, name: 'other' }, b], card)).toMatchObject({ name: 'other' })
    expect(matchAdapter([{ ...a, pci: undefined }], card)).toMatchObject({ used: 1e9 })
    expect(matchAdapter([{ name: 'x', total: 11.9e9, used: 0 }, { name: 'iGPU', total: 1e8, used: 0 }], { ...card, pci: null })).toMatchObject({ name: 'x' })
  })
  it('stays unknown if it is ambiguous, missing or not measurable', () => {
    const twin = { name: 'RTX', total: 12e9, used: 1e9 }
    expect(freeMiB([twin, twin], { ...card, pci: null })).toBeNull()
    expect(freeMiB([], card)).toBeNull()
    expect(freeMiB([{ ...twin, used: -1 }], card)).toBeNull()
    // A measured shortage is a value, not "unknown".
    expect(freeMiB([{ ...twin, used: 12e9 }], card)).toBe(0)
  })
})
