/** Order of two versions such as 0.2.0-rc.1, by the rules of semver.org: a candidate comes before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { core: number[]; pre: string[] } => {
    const [, core = '0', pre = ''] = /^v?([\d.]+)(?:-([\w.-]+))?/.exec(v.trim()) ?? []
    return { core: core.split('.').map(Number), pre: pre ? pre.split('.') : [] }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0)
    if (d) return Math.sign(d)
  }
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length)
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]]
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1
    if (p === q) continue
    const [n, m] = [/^\d+$/.test(p), /^\d+$/.test(q)]
    if (n && m) return Math.sign(Number(p) - Number(q))
    return n !== m ? (n ? -1 : 1) : p < q ? -1 : 1
  }
  return 0
}
