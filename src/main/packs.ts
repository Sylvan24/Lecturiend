import { net } from 'electron'
import { TERM_PACKS, type TermPack } from '../shared/packs'
import type { GlossaryTerm } from '../shared/types'
import { parsePack } from './pack-formats'

const active = new Set<string>()

/** Downloads a term list from its publisher. The renderer provides only the identifier, never an address. */
export async function fetchPack(id: string, progress: (id: string, done: number) => void): Promise<GlossaryTerm[]> {
  const pack = TERM_PACKS.find((p) => p.id === id)
  if (!pack) throw new Error('unknown term list')
  if (active.has(id)) throw new Error('busy')
  active.add(id)
  try {
    const total = pack.files.reduce((a, f) => a + f.bytes, 0)
    let before = 0
    const texts: string[] = []
    for (const f of pack.files) {
      texts.push(await text(f, (n) => progress(id, Math.min(1, (before + n) / total))))
      before += f.bytes
    }
    const terms = await parsePack(pack, texts)
    // An error page or a changed format must not replace an existing list.
    if (terms.length < 50) throw new Error('unexpected content')
    return terms
  } finally {
    active.delete(id)
  }
}

async function text(f: TermPack['files'][number], progress: (n: number) => void): Promise<string> {
  const stall = new AbortController()
  let timer = setTimeout(() => stall.abort(), 30_000)
  try {
    // The network stack of Chromium respects the proxy settings of Windows.
    const r = await net.fetch(f.url, { signal: stall.signal, credentials: 'omit' })
    if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`)
    const parts: Uint8Array[] = []
    let n = 0
    let shown = 0
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(timer)
      timer = setTimeout(() => stall.abort(), 30_000)
      parts.push(chunk)
      n += chunk.length
      // The publisher may update a list, but it does not become several times as long.
      if (n > f.bytes * 3 + 1e6) throw new Error('longer than expected')
      if (performance.now() - shown > 200) {
        shown = performance.now()
        progress(n)
      }
    }
    return Buffer.concat(parts).toString('utf8')
  } finally {
    clearTimeout(timer)
  }
}
