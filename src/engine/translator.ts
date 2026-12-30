import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { language } from '../shared/languages'
import type { Backend, GlossaryTerm, Threads } from '../shared/types'
import { isLooping } from './text'

export interface TranslatorDevice {
  /** ggml device name such as "Vulkan0". The numbers may differ between libraries, so the address has priority. */
  name: string
  backend: Backend
  /** PCI address such as "0000:01:00.0", which is the same in all libraries. */
  pci: string | null
  /** Path of the ggml library for CUDA, which is not part of the engine. */
  library?: string | null
}

export interface TranslatorOptions {
  helperPath: string
  serverPath: string
  modelPath: string
  /** Graphics card, or null for the processor. */
  device: TranslatorDevice | null
  /** Threads for writing single tokens and for reading a prompt. */
  threads: Pick<Threads, 'write' | 'read'>
  /** Number of conversations that can be translated in parallel. */
  lanes?: number
  srcLang: string
  tgtLang: string
  /** Sends the instruction only once per conversation: fewer prompt tokens, slightly lower accuracy. */
  terse?: boolean
  /** Reports a failure of the incremental backend instead of falling back to llama-server. */
  strict?: boolean
  /** Response timeout; configurable for tests. */
  answerMs?: number
  /** The translator is ready, also after a restart. */
  onReady?(): void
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
  /** Preceding sentences and their translations. */
  history?: Turn[]
  terms: GlossaryTerm[]
  /** Conversation this request belongs to, so that the server finds its cache slot. */
  lane?: number
  /** Forced beginning of the output; keeps live captions stable. */
  prefix?: string
  /** Continuation of an earlier translation after `prefix`. The model verifies it instead of generating it again. */
  draft?: string
  /** Maximum number of characters after `prefix`; anything beyond would not be displayed. */
  chars?: number
  /** Retains the wording of the draft if it is almost as likely as the best one: 0.7 means at least half as likely. */
  slack?: number
  /** Length of the beginning of the draft that has already been read. The model needs a clear reason to change it. */
  firm?: number
  signal?: AbortSignal
}

/** The engine process may use a CUDA library for speech, which must never be loaded into the translator. */
function environment(device: TranslatorDevice | null, variable: 'LECTURIEND_BACKEND' | 'GGML_BACKEND_PATH'): NodeJS.ProcessEnv {
  const { GGML_BACKEND_PATH: _speech, ...env } = process.env
  if (!device) return env
  const library = device.backend === 'cuda' ? device.library : null
  return {
    ...env,
    LECTURIEND_DEVICE: `${device.backend} ${device.pci ?? ''}`.trim(),
    ...(library && { [variable]: library })
  }
}

/** Text before a question, between question and answer, and between an answer and the next question. */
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
  firm: number
  lane: number
  signal?: AbortSignal
}

/** A process that hosts the translation model. */
interface Host {
  readonly pid: number | null
  /** Interface that the process reports to be using: "cpu", "cuda" or "vulkan". Null if it does not report one. */
  readonly via: string | null
  start(onExit: (code: number | null) => void): Promise<Template>
  complete(a: Ask): Promise<string>
  stop(): void
  /** Terminates a backend that no longer responds. */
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

/**
 * Response timeout. The slowest computers need 30 s for a long sentence. Must be shorter than the watchdog timeout of
 * the main process.
 */
const ANSWER_MS = 75_000
const SILENT = 'translator does not answer'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Builds the instruction in the format used to train Hy-MT3. */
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

/** Chat formats of the supported models, detected by a marker in the template of the model file. */
export function templateOf(jinja: string): Template | null {
  if (jinja.includes('<｜hy_User｜>')) {
    return { head: '<｜hy_begin▁of▁sentence｜><｜hy_User｜>', ask: '<｜hy_Assistant｜>', next: '<｜hy_place▁holder▁no▁2｜><｜hy_User｜>' }
  }
  if (jinja.includes('<|extra_0|>')) return { head: '<|startoftext|>', ask: '<|extra_0|>', next: '<|eos|><|startoftext|>' }
  return null
}

const lastLines = (log: string): string => log.trim().split('\n').slice(-3).join('\n')

/** Workload counters of the translator, for benchmarks. */
export interface TranslatorWork {
  calls: number
  ms: number
  read: number
  steps: number
  checked: number
  accepted: number
  written: number
}

/**
 * Incremental translation backend (native/lecturiend_translate.cpp), which verifies an earlier translation instead of
 * generating it again.
 */
class NativeBackend implements Host {
  via: string | null = null
  private child: ChildProcess | null = null
  private buf = Buffer.alloc(0)
  private id = 0
  private readonly waiting = new Map<number, { resolve(s: string): void; reject(e: Error): void }>()

  get pid(): number | null {
    return this.child?.pid ?? null
  }

  constructor(
    private readonly exe: string,
    private readonly opt: TranslatorOptions,
    private readonly work: TranslatorWork
  ) {}

  start(onExit: (code: number | null) => void): Promise<Template> {
    const { modelPath, device, threads } = this.opt
    // The process exits when its input closes, so it cannot outlive the engine.
    const child = spawn(this.exe, [modelPath, device?.name ?? 'cpu', '4096', `${threads.write},${threads.read}`], { env: environment(device, 'LECTURIEND_BACKEND'), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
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
            // Engines before 1.3.0 print only the size.
            this.via = rest.length > 1 ? rest[0] : null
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
      // Reject immediately; no response would ever arrive.
      if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) return reject(new Error('translator exited'))
      this.waiting.set(id, { resolve: (s) => resolve(a.prefix + s), reject })
      const prompt = Buffer.from(a.prompt + a.prefix)
      const draft = Buffer.from(a.draft)
      this.child!.stdin!.write(Buffer.concat([Buffer.from(`Q ${id} ${a.max} ${a.chars} ${a.firm} ${Math.round(a.slack * 1000)} ${prompt.length} ${draft.length}\n`), prompt, draft]))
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

/**
 * llama-server as a supervised child process on the loopback interface. It serves parallel conversations and acts as
 * the fallback backend.
 */
class ServerBackend implements Host {
  via: string | null = null
  private child: ChildProcess | null = null
  private base = ''
  private readonly key = randomBytes(16).toString('hex')

  get pid(): number | null {
    return this.child?.pid ?? null
  }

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
      // A conversation is limited to 5000 characters, about 2500 tokens including instructions.
      '-c', String(lanes > 1 ? 3072 * lanes : 4096), '-np', String(lanes), '-t', String(threads.write), '-tb', String(threads.read),
      '--no-ui',
      // The default prompt cache in main memory grows by about 90 MB per minute, up to 8 GB.
      '--cache-ram', '0',
      ...(device ? ['-dev', device.name, '-ngl', '99'] : ['-dev', 'none', '-ngl', '0'])
    ]
    const child = spawn(this.opt.helperPath, args, { env: environment(device, 'GGML_BACKEND_PATH'), windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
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
    // The server does not start with a device that its libraries do not provide.
    this.via = device && (/^[a-z]+/i.exec(device.name)?.[0].toLowerCase() ?? null)
    return this.fetchTemplate()
  }

  /** Extracts the chat template once, so that output can be continued from a prefix. */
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
    const body = { prompt: a.prompt + a.prefix, n_predict: a.max, temperature: 0, cache_prompt: true, id_slot: a.lane }
    const r = (await (await this.post('/completion', body, a.signal)).json()) as { content: string; timings?: { prompt_n: number; predicted_n: number } }
    this.work.read += r.timings?.prompt_n ?? 0
    this.work.steps += r.timings?.predicted_n ?? 0
    this.work.written += r.timings?.predicted_n ?? 0
    // The server cannot limit characters during generation.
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

/** Translates sentences in sequence, using the preceding ones as context. */
export class Translator {
  private backend: Host | null = null
  private closed = false
  /** The backend failed repeatedly and will not be restarted. */
  failed = false
  private restarts = 0
  private ready: Promise<void> = Promise.resolve()
  private template: Template | null = null
  private native: string | null

  /** Number of requests and time spent on them, for benchmarks. */
  readonly work: TranslatorWork = { calls: 0, ms: 0, read: 0, steps: 0, checked: 0, accepted: 0, written: 0 }

  constructor(private readonly opt: TranslatorOptions) {
    const own = join(dirname(opt.serverPath), 'lecturiend-translate.exe')
    this.native = (opt.lanes ?? 1) === 1 && existsSync(own) ? own : null
  }

  /** Process of the running translator. */
  get pid(): number | null {
    return this.backend?.pid ?? null
  }

  get via(): string | null {
    return this.backend?.via ?? null
  }

  start(): Promise<void> {
    this.ready = this.launch()
    return this.ready
  }

  /**
   * Waits for a response or terminates an unresponsive backend. The request is then repeated on its successor, as
   * after any other failure.
   */
  private async answer(b: Host, a: Ask): Promise<string> {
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
        // Fall back to llama-server if the incremental backend fails.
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
      // The first request compiles the GPU pipelines, which should happen before the user speaks.
      await this.answer(b, { prompt: this.conversation({ text: 'Hello.', background: '', terms: [] }, [], ''), prefix: '', max: 8, draft: '', chars: 0, slack: 0, firm: 0, lane: 0 })
      // Until here, a failure is handled below. Afterwards it is reported through the exit of the process.
      running = true
      this.opt.onReady?.()
    } catch (e) {
      if (!this.native || this.closed || this.opt.strict) throw e
      this.native = null
      b.stop()
      return this.launch()
    }
  }

  /**
   * Preceding sentences are presented as a conversation that already took place. The model still has them in its KV
   * cache, so only the new sentence is processed, and names and terms remain consistent.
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
      const { prefix = '', draft = '', chars = 0, slack = 0, firm = 0, lane = 0, signal } = r
      const s = await this.answer(this.backend!, { prompt: this.conversation(r, history, background), prefix, max, draft, chars, slack, firm, lane, signal }).finally(
        () => (this.work.ms += performance.now() - began)
      )
      return s.replace(/\s*\n\s*/g, this.opt.tgtLang === 'zh' ? '' : ' ').trim()
    }
    const history = r.history ?? []
    const out = await run(history, r.background).catch(async (e: Error) => {
      if (r.signal?.aborted || this.closed) throw e
      // The backend exited during this sentence or could not accept it. The request is repeated on its successor
      // without context. After a forced termination, the exit event and the new process may take a moment.
      const { ready } = this
      for (let i = 0; e.message === SILENT && this.ready === ready && !this.failed && i < 60; i++) await sleep(50)
      await this.ready
      return run([], '')
    })
    // Small models occasionally copy context into the output; retry without it.
    const suspicious = !out || LEAK.test(out) || isLooping(out) || out.length > r.text.length * 3 + 40
    if (suspicious && (r.background || history.length) && !r.signal?.aborted) return run([], '')
    this.restarts = 0
    return out
  }
}
