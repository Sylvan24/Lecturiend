import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { accelerationOf, type Acceleration, type Placement } from '../shared/acceleration'
import type { Runtime } from './engines'

const known = new Map<string, string[]>()

/** Processor libraries in a folder of the engine that export the kernels of Lecturiend. */
function ownLibraries(dir: string): string[] {
  let names = known.get(dir)
  if (!names) {
    names = readdirSync(dir).filter((f) => /^ggml-cpu.*\.dll$/i.test(f) && readFileSync(join(dir, f)).includes('lecturiend_active')).map((f) => f.toLowerCase())
    known.set(dir, names)
  }
  return names
}

/** Determines which libraries the processes of the engine have loaded. */
export async function inspect(p: Placement, r: Runtime, speechFolder: string, helper: (args: string[]) => Promise<string>): Promise<Acceleration> {
  const pids = [p.speechPid, ...(p.translatePid ? [p.translatePid] : [])]
  const [speech = [], translate = []] = JSON.parse(await helper(['modules', ...pids.map(String)])) as string[][]
  return accelerationOf(r.version, p, { speech, translate }, { speech: ownLibraries(r.speech ? dirname(r.speech) : speechFolder), translate: ownLibraries(r.llama) })
}
