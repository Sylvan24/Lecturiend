/** Compares two versions according to semver.org; a pre-release such as 0.2.0-rc.1 precedes its release. */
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

export interface Release {
  tag_name: string
  prerelease: boolean
  draft?: boolean
}

/** Published engine versions, newest first. Pre-releases are included only if the application is one as well. */
export function engineVersions(releases: Release[], app: string): string[] {
  return releases
    .filter((r) => !r.draft && /^engine-v\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(r.tag_name))
    .map((r) => ({ version: r.tag_name.slice('engine-v'.length), pre: r.prerelease }))
    .filter((r) => app.includes('-') || !(r.pre || r.version.includes('-')))
    .map((r) => r.version)
    .sort((a, b) => compareVersions(b, a))
}

/** Newest published application version. Tags of engine releases do not match. Pre-releases are considered only if the current version is one as well. */
export function newestVersion(releases: Release[], current: string): string | null {
  const versions = releases
    .filter((r) => !r.draft && (!r.prerelease || current.includes('-')) && /^v?\d+\.\d+\.\d+/.test(r.tag_name) && (current.includes('-') || !r.tag_name.includes('-')))
    .map((r) => r.tag_name.replace(/^v/, ''))
  return versions.sort(compareVersions).at(-1) ?? null
}
