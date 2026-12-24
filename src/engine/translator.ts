import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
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
  signal?: AbortSignal
  onToken?(soFar: string): void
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

/** Runs llama-server as a supervised child process and talks to it over loopback. */
export class Translator {
  private child: ChildProcess | null = null
  private base = ''
  private readonly key = randomBytes(16).toString('hex')
  private closed = false
  private restarts = 0
  private ready: Promise<void> = Promise.resolve()
  /** Text before a question, between question and answer, and between answer and next question. */
  private template: { head: string; ask: string; next: string } | null = null

  /** Requests sent and the time spent on them, for benchmarks. */
  readonly work = { calls: 0, ms: 0 }

  constructor(private readonly opt: TranslatorOptions) {}

  start(): Promise<void> {
    this.ready = this.launch()
    return this.ready
  }

  stop(): void {
    this.closed = true
    const c = this.child
    this.child = null
    if (c) {
      c.stdin?.end()
      setTimeout(() => c.exitCode === null && c.kill(), 1500).unref()
    }
  }

  private async launch(): Promise<void> {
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
      if (this.closed || this.child !== child || !this.template) return
      if (++this.restarts > 3) {
        this.opt.onFatal(`exit ${code}`)
        return
      }
      this.opt.onRestart(`exit ${code}`)
      this.ready = this.launch()
      this.ready.catch((e: Error) => this.opt.onFatal(e.message))
    })
    const deadline = Date.now() + 120_000
    for (;;) {
      if (exited) throw new Error(log.trim().split('\n').slice(-3).join('\n') || 'translator exited')
      if (Date.now() > deadline) throw new Error('translator start timed out')
      try {
        if ((await fetch(this.base + '/health', { signal: AbortSignal.timeout(2000) })).ok) break
      } catch {
        /* still loading */
      }
      await sleep(120)
    }
    this.template = await this.fetchTemplate()
    // The first request compiles GPU pipelines; do it before the user speaks.
    await this.complete(this.conversation({ text: 'Hello.', background: '', terms: [] }, [], ''), '', 8)
  }

  /** Learn the chat template once so output can be continued from a prefix. */
  private async fetchTemplate(): Promise<{ head: string; ask: string; next: string }> {
    const mark = '\u241ELECTURIEND\u241E'
    const messages = ['user', 'assistant', 'user'].map((role) => ({ role, content: mark }))
    const { prompt } = (await (await this.post('/apply-template', { messages })).json()) as { prompt: string }
    const parts = prompt.split(mark)
    if (parts.length !== 4) throw new Error('unexpected chat template')
    return { head: parts[0], ask: parts[3], next: parts[2] }
  }

  /**
   * Earlier sentences are given as a conversation that already took place. The
   * server still has it in its cache, so only the new sentence has to be read,
   * and the model sees how it translated names and terms before.
   */
  private conversation(r: TranslateRequest, history: Turn[], background: string): string {
    const { head, ask, next } = this.template!
    const { tgtLang, terse } = this.opt
    const question = (text: string, first: boolean, extra: Pick<TranslateRequest, 'background' | 'terms'>): string =>
      terse && !first && !extra.terms.length ? text : buildPrompt({ text, ...extra }, tgtLang)
    const plain = { background: '', terms: [] }
    const past = history.map((t, i) => question(t.src, i === 0, plain) + ask + t.tgt + next).join('')
    return head + past + question(r.text, !history.length, { background, terms: r.terms }) + ask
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

  private async complete(
    prompt: string,
    prefix: string,
    maxTokens: number,
    signal?: AbortSignal,
    onToken?: (s: string) => void,
    lane = 0
  ): Promise<string> {
    const r = await this.post(
      '/completion',
      {
        prompt: prompt + prefix,
        n_predict: maxTokens,
        temperature: 0,
        repeat_penalty: 1.05,
        cache_prompt: true,
        id_slot: lane,
        stream: true
      },
      signal
    )
    let out = prefix
    let buf = ''
    const dec = new TextDecoder()
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const l of lines) {
        if (!l.startsWith('data: ') || l.startsWith('data: [')) continue
        const piece = (JSON.parse(l.slice(6)) as { content?: string }).content
        if (piece) {
          out += piece
          onToken?.(out)
        }
      }
    }
    return out
  }

  async translate(r: TranslateRequest): Promise<string> {
    await this.ready
    const max = 48 + r.text.length
    const run = async (history: Turn[], background: string): Promise<string> => {
      const began = performance.now()
      this.work.calls++
      const s = await this.complete(this.conversation(r, history, background), r.prefix ?? '', max, r.signal, r.onToken, r.lane).finally(
        () => (this.work.ms += performance.now() - began)
      )
      return s.replace(/\s*\n\s*/g, this.opt.tgtLang === 'zh' ? '' : ' ').trim()
    }
    const history = r.history ?? []
    const out = await run(history, r.background)
    // Context occasionally leaks into the output of small models; retry without it.
    const suspicious = !out || LEAK.test(out) || isLooping(out) || out.length > r.text.length * 3 + 40
    if (suspicious && (r.background || history.length) && !r.signal?.aborted) return run([], '')
    this.restarts = 0
    return out
  }
}
