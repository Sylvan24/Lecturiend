const cjk = /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/

/** Words with the space behind them. A space at the beginning separates the text from the part before it. */
export const inkParts = (text: string): string[] =>
  (cjk.test(text) ? text.match(/[\w'’.-]+\s*|[^\w]/gu) : text.match(/^\s+|\S+\s*/g)) ?? []

export interface Inked {
  key: number
  part: string
}

/**
 * Assigns the words of a new text to those of the previous one, so that unchanged words keep their key wherever they move. Only
 * words with a new key are drawn again. A word that is still growing ("recog", "recognition") also keeps its key.
 */
export function follow(before: Inked[], parts: string[]): Inked[] {
  const [a, b] = [before.map((x) => x.part.trim()), parts.map((p) => p.trim())]
  // Longest common subsequence, computed from the end.
  const n = b.length + 1
  const common = new Uint16Array((a.length + 1) * n)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) common[i * n + j] = a[i] === b[j] ? common[(i + 1) * n + j + 1] + 1 : Math.max(common[(i + 1) * n + j], common[i * n + j + 1])
  }
  let next = before.reduce((m, x) => Math.max(m, x.key), 0) + 1
  let i = 0
  return parts.map((part, j) => {
    while (i < a.length && a[i] !== b[j] && common[(i + 1) * n + j] === common[i * n + j] && !(b[j].startsWith(a[i]) && a[i].length > 1)) i++
    const kept = i < a.length && (a[i] === b[j] ? common[i * n + j] === common[(i + 1) * n + j + 1] + 1 : a[i].length > 1 && b[j].startsWith(a[i]))
    return { key: kept ? before[i++].key : next++, part }
  })
}
