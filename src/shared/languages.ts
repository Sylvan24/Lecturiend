/**
 * Supported languages. `stream` is the locale of the streaming recognizer, `asr` the code of the refinement
 * recognizer, and `mt` the names used in Chinese and English translation prompts.
 */
export interface Language {
  code: string
  zh: string
  en: string
  native: string
  stream: string
  asr: string
}

export const LANGUAGES: Language[] = [
  { code: 'en', zh: '英语', en: 'English', native: 'English', stream: 'en-US', asr: 'en' },
  { code: 'zh', zh: '简体中文', en: 'Simplified Chinese', native: '简体中文', stream: 'zh-CN', asr: 'zh' }
]

export const language = (code: string): Language => LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0]

export const isCjk = (code: string): boolean => code === 'zh' || code === 'ja'
