/**
 * Languages offered in the UI: English and Chinese only, by decision of the owner.
 * The models know more. `stream` is the locale for the streaming
 * recogniser, `asr` the code for the refinement recogniser, `mt` the names the
 * translation model expects inside Chinese / English prompts.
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
