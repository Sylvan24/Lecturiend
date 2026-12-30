/**
 * Checks that a translation follows its source if a number, a negation or a comparison was recognized incorrectly at first. The
 * translation of the incorrect sentence is passed as a draft that has been read completely, which is the hardest case for the
 * tolerance of the translator (`kReadSlack`). Prints every result that differs from an independent translation.
 *
 * Usage: node bench/run.mjs corrections --from en --model model.gguf [--llama folder] [--cuda library]
 */
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { getAvailableBackendsAsync, initialize } from 'transcribe-cpp'
import { numberTerms } from '../src/engine/numbers'
import { deviceOf } from '../src/engine/recognizer'
import { Translator } from '../src/engine/translator'

/** Both sentences of a pair are used as the correct one in turn. */
const PAIRS: Record<string, [string, string][]> = {
  en: [['The error rate is 15 percent.', 'The error rate is 50 percent.'],
    ['We need thirteen samples for each class.', 'We need thirty samples for each class.'],
    ['This matrix is invertible.', 'This matrix is not invertible.'],
    ['The function is not continuous at zero.', 'The function is continuous at zero.'],
    ['You should always normalize the input before training.', 'You should never normalize the input before training.'],
    ['The variance increases if the sample size decreases.', 'The variance decreases if the sample size increases.'],
    ['The second algorithm is faster than the first one.', 'The second algorithm is slower than the first one.'],
    ['The deadline is the fourteenth of March.', 'The deadline is the fortieth day of March.'],
    ['The array has at least two elements.', 'The array has at most two elements.'],
    ['Inflation rose by 2.5 percent in 1974.', 'Inflation rose by 2.5 percent in 1979.'],
    ['The null hypothesis cannot be rejected.', 'The null hypothesis can be rejected.'],
    ['There are 8 bits in a byte and 1024 bytes in a kilobyte.', 'There are 8 bits in a byte and 1000 bytes in a kilobyte.'],
    ['X is greater than Y.', 'X is less than Y.'],
    ['Demand falls when the price goes up.', 'Demand rises when the price goes up.'],
    ['The key of a node is greater than or equal to the keys of its children.', 'The key of a node is less than or equal to the keys of its children.'],
    ['He was born in 1815 in London.', 'He was born in 1850 in London.']],
  zh: [['错误率是百分之十五。', '错误率是百分之五十。'],
    ['这个矩阵是可逆的。', '这个矩阵是不可逆的。'],
    ['这个函数在零点不连续。', '这个函数在零点连续。'],
    ['每个类别需要十四个样本。', '每个类别需要四十个样本。'],
    ['价格上升时需求下降。', '价格上升时需求上升。'],
    ['数组至少有两个元素。', '数组至多有两个元素。'],
    ['第二个算法比第一个快。', '第二个算法比第一个慢。'],
    ['我们不能拒绝原假设。', '我们可以拒绝原假设。'],
    ['他出生于一八一五年。', '他出生于一八五零年。'],
    ['训练之前一定要归一化。', '训练之前不要归一化。'],
    ['样本越大，方差越小。', '样本越小，方差越大。'],
    ['作业下周四交。', '作业下周日交。']]
}

const { values: a } = parseArgs({
  options: { from: { type: 'string', default: 'en' }, model: { type: 'string' }, llama: { type: 'string', default: 'resources/llama' }, device: { type: 'string', default: 'cuda' }, cuda: { type: 'string' } }
})
const from = a.from as 'en' | 'zh'
const to = from === 'en' ? 'zh' : 'en'
await initialize()
const gpu = a.device === 'cpu' ? null : ((await getAvailableBackendsAsync()).find((d) => d.kind === a.device) ?? null)
const mt = new Translator({
  helperPath: join(a.llama!, 'lecturiend-translate.exe'), serverPath: join(a.llama!, 'llama-server.exe'), modelPath: a.model!, device: deviceOf(gpu, a.cuda ?? null),
  threads: { write: 5, read: 6 }, srcLang: from, tgtLang: to, terse: gpu === null, strict: true,
  onRestart: (d) => console.error(d), onFatal: (d) => (console.error(d), process.exit(1))
})
await mt.start()
const translate = (text: string, draft = ''): Promise<string> =>
  mt.translate({ text, background: '', history: [], terms: numberTerms(text, to), ...(draft && { draft, firm: draft.length, slack: 0.7 }) })
let [same, kept, count] = [0, 0, 0]
for (const [x, y] of PAIRS[from]) {
  for (const [right, wrong] of [[x, y], [y, x]]) {
    const draft = await translate(wrong)
    const alone = await translate(right)
    const now = await translate(right, draft)
    count++
    if (now === alone) same++
    else console.log(`${right}\n  draft  ${draft}\n  alone  ${alone}\n  now    ${now}`)
    if (now === draft && draft !== alone) kept++
  }
}
console.log(`${count} corrections: ${same} identical to an independent translation, ${kept} not corrected`)
process.exit(0)
