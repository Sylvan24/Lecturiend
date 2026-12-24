/** What an error says, without the file it is about: its name may be the title of a lecture. */
export function textOf(what: unknown): string {
  if (!(what instanceof Error)) return String(what)
  const { path, dest } = what as { path?: unknown; dest?: unknown }
  let text = what.stack ?? what.message
  for (const p of [path, dest]) if (typeof p === 'string' && p) text = text.replaceAll(p, '<file>')
  return text
}

/** Makes a technical message fit for a log: short, on few lines, without the name of the user in paths. */
export function clean(text: string, home: string): string {
  const slashes = [home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')]
  let out = text
  for (const h of slashes) if (h.length > 3) out = out.replaceAll(new RegExp(h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '~')
  return out.slice(0, 2000).trimEnd().replace(/\r?\n/g, '\n    ')
}
