const cjk = /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/

/** Words with the space behind them. A space at the beginning separates the text from the part before it. */
export const inkParts = (text: string): string[] =>
  (cjk.test(text) ? text.match(/[\w'’.-]+\s*|[^\w]/gu) : text.match(/^\s+|\S+\s*/g)) ?? []
