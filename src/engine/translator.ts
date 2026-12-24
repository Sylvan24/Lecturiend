import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { language } from '../shared/languages'
import type { GlossaryTerm } from '../shared/types'
import { isLooping } from './text'

export interface TranslatorOptions {
  helperPath: string
  serverPath: string
  modelPath: string
  /** ggml device name such as "Vulkan0", or null for CPU. */
  device: string | null
  threads: number
  /** Conversations that can be translated at the same time. */
  lanes?: number
  srcLang: string
  tgtLang: string
  /** Give the instruction only once per conversation: fewer tokens to read, slightly less accurate. */
  terse?: boolean
  /** How long an answer may take; for tests. */
  answerMs?: number
  onRestart(detail: string): void
  onFatal(detail: string): void
}

/** A sentence and its translation. */
export interface Turn {
  src: string
  tgt: string
}

export interface TranslateRequest {
  text: string
  background: string
  /** Sentences translated before this one. */
  history?: Turn[]
  terms: GlossaryTerm[]
  /** Which conversation this belongs to, so the server finds it in its cache. */
  lane?: number
  /** Text the output must start with; used to keep live captions steady. */
  prefix?: string
  /** What an earlier translation said after `prefix`. The model checks it instead of writing it anew. */
  draft?: string
  /** Stop after this many characters behind `prefix`; the rest would not be shown. */
  chars?: number
  /** Keep the draft's wording where it is almost as likely as the best one: 0.7 means at least half as likely. */
  slack?: number
  /** May take longer if that saves energy. */
  frugal?: boolean
  signal?: AbortSignal
}

/** Text before a question, between question and answer, and between answer and next question. */
export interface Template {
  head: string
  ask: string
  next: string
}

interface Ask {
  prompt: string
  prefix: string
  max: number
  draft: string
  chars: number
  slack: number
  frugal: boolean
  lane: number
  signal?: AbortSignal
}

/** A program that holds the model. */
interface Backend {
  start(onExit: (code: number | null) => void): Promise<Template>
  complete(a: Ask): Promise<string>
  stop(): void
  /** End it at once; it does not answer. */
  kill(): void
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => (a && typeof a === 'object' ? resolve(a.port) : reject(new Error('no port'))))
    })
  })

/** The slowest computers need half a minute for a long sentence. One that takes this long will never be ready. Less than the main process waits for a sign of life. */
const ANSWER_MS = 75_000
const SILENT = 'translator does not answer'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Build the instruction in the format Hy-MT3 was trained on. */
export function buildPrompt(r: Pick<TranslateRequest, 'text' | 'background' | 'terms'>, tgtLang: string): string {
  const parts: string[] = []
  if (tgtLang === 'zh') {
    if (r.terms.length) {
      parts.push('参考下面的翻译：\n' + r.terms.map((t) => `${t.src} 翻译成 ${t.tgt}`).join('\n'))
    }
    const rule = '注意只需要输出翻译后的结果，不要额外解释'
    if (r.background) {
      parts.push(`【背景信息】\n${r.background}`)
      parts.push(`请结合背景信息将以下文本翻译为简体中文，${rule}：`)
      parts.push(`【待翻译文本】\n${r.text}`)
    } else parts.push(`将以下文本翻译为简体中文，${rule}：`, r.text)
  } else {
    const name = language(tgtLang).en
    if (r.terms.length) {
      parts.push('Reference the following translations:\n' + r.terms.map((t) => `${t.src} translates to ${t.tgt}`).join('\n'))
    }
    const rule = 'Note that you must ONLY output the translated result without any additional explanation'
    if (r.background) {
      parts.push(`[Background Information]\n${r.background}`)
      parts.push(`Please translate the following text into ${name}, taking the provided background information into consideration. ${rule}.`)
      parts.push(`[Source Text]\n${r.text}`)
    } else parts.push(`Translate the following text into ${name}. ${rule}:`, r.text)
  }
  return parts.join('\n\n')
}

const LEAK = /【(?:背景信息|待翻译文本)】|\[(?:Background Information|Source Text)\]/

/** The chat format of the models this app offers, recognised by a mark in the template inside the model file. */
export function templateOf(jinja: string): Template | null {
  if (jinja.includes('<｜hy_User｜>')) {
    return { head: '<｜hy_begin▁of▁sentence｜><｜hy_User｜>', ask: '<｜hy_Assistant｜>', next: '<｜hy_place▁holder▁no▁2｜><｜hy_User｜>' }
  }
  if (jinja.includes('<|extra_0|>')) return { head: '<|startoftext|>', ask: '<|extra_0|>', next: '<|eos|><|startoftext|>' }
  return null
}

const lastLines = (log: string): string => log.trim().split('\n').slice(-3).join('\n')

/** Counts what the translator did, for benchmarks. */
export interface TranslatorWork {
  calls: number
  ms: number
  read: number
  steps: number
  checked: number
  accepted: number
  written: number
}

/** Our own program (native/lecturiend_translate.cpp): checks an earlier translation instead of writing everything again. */
class NativeBackend implements Backend {
  private child: ChildProcess | null = null
  private buf = Buffer.alloc(0)
  private id = 0
  private readonly waiting = new Map<number, { resolve(s: string): void; reject(e: Error): void }>()

  constructor(
    private readonly exe: string,
    private readonly opt: TranslatorOptions,
    private readonly work: TranslatorWork
  ) {}

  start(onExit: (code: number | null) => void): Promise<Template> {
    const { modelPath, device, threads } = this.opt
    // It ends by itself when its input closes, so it cannot outlive the engine.
    const child = spawn(this.exe, [modelPath, device ?? 'cpu', '4096', String(threads)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    let log = ''
    child.stderr.on('data', (d: Buffer) => (log = (log + d.toString()).slice(-4000)))
    child.stdin.on('error', () => {})
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('translator start timed out'))
        child.kill()
      }, 120_000)
      const gone = (code: number | null): void => {
        clearTimeout(timer)
        const e = new Error(lastLines(log) || 'translator exited')
        reject(e)
        for (const w of this.waiting.values()) w.reject(e)
        this.waiting.clear()
        onExit(code)
      }
      child.on('error', () => gone(null))
      child.on('exit', gone)
      child.stdout.on('data', (d: Buffer) => {
        this.buf = Buffer.concat([this.buf, d])
        for (;;) {
          const end = this.buf.indexOf(10)
          if (end < 0) return
          const [kind, ...rest] = this.buf.subarray(0, end).toString().split(' ')
          const n = rest.map(Number)
          const size = n[n.length - 1]
          if (this.buf.length < end + 1 + size) return
          const text = this.buf.subarray(end + 1, end + 1 + size).toString()
          this.buf = this.buf.subarray(end + 1 + size)
          if (kind === 'OK') {
            clearTimeout(timer)
            const t = templateOf(text)
            if (t) resolve(t)
            else {
              reject(new Error('unexpected chat template'))
              child.kill()
            }
          } else this.answered(n, text)
        }
      })
    })
  }

  private answered([id, status, read, steps, checked, accepted, written]: number[], text: string): void {
    const w = this.waiting.get(id)
    this.waiting.delete(id)
    Object.entries({ read, steps, checked, accepted, written }).forEach(([k, v]) => (this.work[k as keyof TranslatorWork] += v))
    if (status === 0 || status === 1) w?.resolve(text.replace(/\uFFFD+$/, ''))
    else w?.reject(new Error(status === 2 ? 'aborted' : 'translation failed'))
  }

  complete(a: Ask): Promise<string> {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      if (a.signal?.aborted) return reject(new Error('aborted'))
      // Nobody would ever answer.
      if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) return reject(new Error('translator exited'))
      this.waiting.set(id, { resolve: (s) => resolve(a.prefix + s), reject })
      const prompt = Buffer.from(a.prompt + a.prefix)
      const draft = Buffer.from(a.draft)
      this.child!.stdin!.write(Buffer.concat([Buffer.from(`Q ${id} ${a.max} ${a.chars} ${a.frugal ? 1 : 0} ${Math.round(a.slack * 1000)} ${prompt.length} ${draft.length}\n`), prompt, draft]))
      a.signal?.addEventListener('abort', () => this.waiting.has(id) && this.child?.stdin?.write(`X ${id}\n`), { once: true })
    })
  }

  kill(): void {
    this.child?.kill()
  }

  stop(): void {
    const c = this.child
    c?.stdin?.end()
    if (c) setTimeout(() => c.exitCode === null && c.kill(), 1500).unref()
  }
}

/** llama-server as a supervised child process, over loopback: several conversations at once, and the fallback. */
class ServerBackend implements Backend {
  private child: ChildProcess | null = null
  private base = ''
  private readonly key = randomBytes(16).toString('hex')

  constructor(
    private readonly opt: TranslatorOptions,
    private readonly work: TranslatorWork
  ) {}

  async start(onExit: (code: number | null) => void): Promise<Template> {
    const port = await freePort()
    this.base = `http://127.0.0.1:${port}`
    const { device, threads, lanes = 1 } = this.opt
    const args = [
      'supervise', this.opt.serverPath,
      '-m', this.opt.modelPath,
      '--host', '127.0.0.1', '--port', String(port), '--api-key', this.key,
      // A conversation holds at most 5000 characters, about 2500 tokens with instructions.
      '-c', String(lanes > 1 ? 3072 * lanes : 4096), '-np', String(lanes), '-t', String(threads),
      '--no-ui',
      // By default old prompts pile up in main memory, about 90 MB a minute and up to 8 GB.
      '--cache-ram', '0',
      ...(device ? ['-dev', device, '-ngl', '99'] : ['-dev', 'none', '-ngl', '0'])
    ]
    const child = spawn(this.opt.helperPath, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    this.child = child
    let log = ''
    child.stderr?.on('data', (d: Buffer) => (log = (log + d.toString()).slice(-4000)))
    child.stdin?.on('error', () => {})
    let exited = false
    child.on('error', () => (exited = true))
    child.on('exit', (code) => {
      exited = true
      onExit(code)
    })
    const deadline = Date.now() + 120_000
    for (;;) {
      if (exited) throw new Error(lastLines(log) || 'translator exited')
      if (Date.now() > deadline) throw new Error('translator start timed out')
      try {
        if ((await fetch(this.base + '/health', { signal: AbortSignal.timeout(2000) })).ok) break
      } catch {
        /* still loading */
      }
      await sleep(120)
    }
    return this.fetchTemplate()
  }

  /** Learn the chat template once so output can be continued from a prefix. */
  private async fetchTemplate(): Promise<Template> {
    const mark = '\u241ELECTURIEND\u241E'
    const messages = ['user', 'assistant', 'user'].map((role) => ({ role, content: mark }))
    const { prompt } = (await (await this.post('/apply-template', { messages })).json()) as { prompt: string }
    const parts = prompt.split(mark)
    if (parts.length !== 4) throw new Error('unexpected chat template')
    return { head: parts[0], ask: parts[3], next: parts[2] }
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    const r = await fetch(this.base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
      body: JSON.stringify(body),
      signal
    })
    if (!r.ok) throw new Error(`translator ${r.status}: ${(await r.text()).slice(0, 200)}`)
    return r
  }

  async complete(a: Ask): Promise<string> {
    const body = { prompt: a.prompt + a.prefix, n_predict: a.max, temperature: 0, repeat_penalty: 1.05, cache_prompt: true, id_slot: a.lane }
    const r = (await (await this.post('/completion', body, a.signal)).json()) as { content: string; timings?: { prompt_n: number; predicted_n: number } }
    this.work.read += r.timings?.prompt_n ?? 0
    this.work.steps += r.timings?.predicted_n ?? 0
    this.work.written += r.timings?.predicted_n ?? 0
    // It cannot count characters while it writes.
    return a.prefix + (a.chars ? r.content.slice(0, a.chars) : r.content)
  }

  kill(): void {
    this.child?.kill()
  }

  stop(): void {
    const c = this.child
    c?.stdin?.end()
    if (c) setTimeout(() => c.exitCode === null && c.kill(), 1500).unref()
  }
}

/** Translates one sentence after the other, in the light of those before. */
export class Translator {
  private backend: Backend | null = null
  private closed = false
  /** It ended too often and will not come back. */
  failed = false
  private restarts = 0
  private ready: Promise<void> = Promise.resolve()
  private template: Template | null = null
  private native: string | null

  /** Requests sent and the time spent on them, for benchmarks. */
  readonly work: TranslatorWork = { calls: 0, ms: 0, read: 0, steps: 0, checked: 0, accepted: 0, written: 0 }

  constructor(private readonly opt: TranslatorOptions) {
    const own = join(dirname(opt.serverPath), 'lecturiend-translate.exe')
    this.native = (opt.lanes ?? 1) === 1 && existsSync(own) ? own : null
  }

  start(): Promise<void> {
    this.ready = this.launch()
    return this.ready
  }

  /** An answer, or the end of a program that gives none. Its successor is then asked, as after any other failure. */
  private async answer(b: Backend, a: Ask): Promise<string> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(SILENT))
        b.kill()
      }, this.opt.answerMs ?? ANSWER_MS)
    })
    try {
      return await Promise.race([b.complete(a), late])
    } finally {
      clearTimeout(timer)
    }
  }

  stop(): void {
    this.closed = true
    this.backend?.stop()
    this.backend = null
  }

  private async launch(): Promise<void> {
    const b = this.native ? new NativeBackend(this.native, this.opt, this.work) : new ServerBackend(this.opt, this.work)
    this.backend = b
    let running = false
    try {
      this.template = await b.start((code) => {
        if (!running || this.closed || this.backend !== b) return
        // Should our own program fail, the general server takes over.
        this.native = null
        if (++this.restarts > 3) {
          this.failed = true
          this.opt.onFatal(`exit ${code}`)
          return
        }
        this.opt.onRestart(`exit ${code}`)
        this.ready = this.launch()
        this.ready.catch((e: Error) => {
          this.failed = true
          this.opt.onFatal(e.message)
        })
      })
      running = true
      // The first request compiles GPU pipelines; do it before the user speaks.
      await this.answer(b, { prompt: this.conversation({ text: 'Hello.', background: '', terms: [] }, [], ''), prefix: '', max: 8, draft: '', chars: 0, slack: 0, frugal: false, lane: 0 })
    } catch (e) {
      if (!this.native || this.closed) throw e
      this.native = null
      running = false
      b.stop()
      return this.launch()
    }
  }

  /**
   * Earlier sentences are given as a conversation that already took place. The
   * model still has it in its cache, so only the new sentence has to be read,
   * and it sees how it translated names and terms before.
   */
  private conversation(r: Pick<TranslateRequest, 'text' | 'background' | 'terms'>, history: Turn[], background: string): string {
    const { head, ask, next } = this.template!
    const { tgtLang, terse } = this.opt
    const question = (text: string, first: boolean, extra: Pick<TranslateRequest, 'background' | 'terms'>): string =>
      terse && !first && !extra.terms.length ? text : buildPrompt({ text, ...extra }, tgtLang)
    const plain = { background: '', terms: [] }
    const past = history.map((t, i) => question(t.src, i === 0, plain) + ask + t.tgt + next).join('')
    return head + past + question(r.text, !history.length, { background, terms: r.terms }) + ask
  }

  async translate(r: TranslateRequest): Promise<string> {
    await this.ready
    const max = 48 + r.text.length
    const run = async (history: Turn[], background: string): Promise<string> => {
      const began = performance.now()
      this.work.calls++
      const { prefix = '', draft = '', chars = 0, slack = 0, frugal = false, lane = 0, signal } = r
      const s = await this.answer(this.backend!, { prompt: this.conversation(r, history, background), prefix, max, draft, chars, slack, frugal, lane, signal }).finally(
        () => (this.work.ms += performance.now() - began)
      )
      return s.replace(/\s*\n\s*/g, this.opt.tgtLang === 'zh' ? '' : ' ').trim()
    }
    const history = r.history ?? []
    const out = await run(history, r.background).catch(async (e: Error) => {
      if (r.signal?.aborted || this.closed) throw e
      // The program ended in the middle of this sentence, or could not take it. Ask its successor, without the past.
      // One that was just stopped needs a moment until its end is known and the next one is on its way.
      const { ready } = this
      for (let i = 0; e.message === SILENT && this.ready === ready && !this.failed && i < 60; i++) await sleep(50)
      await this.ready
      return run([], '')
    })
    // Context occasionally leaks into the output of small models; retry without it.
    const suspicious = !out || LEAK.test(out) || isLooping(out) || out.length > r.text.length * 3 + 40
    if (suspicious && (r.background || history.length) && !r.signal?.aborted) return run([], '')
    this.restarts = 0
    return out
  }
}
