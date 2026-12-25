/** Returns the message of an error without the affected path, because a file name may contain the title of a lecture. */
export function textOf(what: unknown): string {
  if (!(what instanceof Error)) return String(what)
  const { path, dest } = what as { path?: unknown; dest?: unknown }
  let text = what.stack ?? what.message
  for (const p of [path, dest]) if (typeof p === 'string' && p) text = text.replaceAll(p, '<file>')
  return text
}

/** Prepares a technical message for the log: limited length, few lines, no user name in paths. */
export function clean(text: string, home: string): string {
  const slashes = [home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')]
  let out = text
  for (const h of slashes) if (h.length > 3) out = out.replaceAll(new RegExp(h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '~')
  return out.slice(0, 2000).trimEnd().replace(/\r?\n/g, '\n    ')
}
