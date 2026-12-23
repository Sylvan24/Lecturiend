/**
 * Languages offered in the UI. `stream` is the locale for the streaming
 * recogniser, `asr` the code for the refinement recogniser, `mt` the names the
 * translation model expects inside Chinese / English prompts.
 */
export interface Language {
  code: string
  zh: string
  en: string
  native: string
  stream: string
  asr: string | null
}

export const LANGUAGES: Language[] = [
  { code: 'en', zh: '英语', en: 'English', native: 'English', stream: 'en-US', asr: 'en' },
  { code: 'zh', zh: '简体中文', en: 'Simplified Chinese', native: '简体中文', stream: 'zh-CN', asr: 'zh' },
  { code: 'ja', zh: '日语', en: 'Japanese', native: '日本語', stream: 'ja-JP', asr: 'ja' },
  { code: 'ko', zh: '韩语', en: 'Korean', native: '한국어', stream: 'ko-KR', asr: 'ko' },
  { code: 'fr', zh: '法语', en: 'French', native: 'Français', stream: 'fr-FR', asr: 'fr' },
  { code: 'de', zh: '德语', en: 'German', native: 'Deutsch', stream: 'de-DE', asr: 'de' },
  { code: 'es', zh: '西班牙语', en: 'Spanish', native: 'Español', stream: 'es-ES', asr: 'es' },
  { code: 'pt', zh: '葡萄牙语', en: 'Portuguese', native: 'Português', stream: 'pt-BR', asr: 'pt' },
  { code: 'it', zh: '意大利语', en: 'Italian', native: 'Italiano', stream: 'it-IT', asr: 'it' },
  { code: 'ru', zh: '俄语', en: 'Russian', native: 'Русский', stream: 'ru-RU', asr: 'ru' },
  { code: 'ar', zh: '阿拉伯语', en: 'Arabic', native: 'العربية', stream: 'ar-AR', asr: 'ar' },
  { code: 'hi', zh: '印地语', en: 'Hindi', native: 'हिन्दी', stream: 'hi-IN', asr: 'hi' },
  { code: 'vi', zh: '越南语', en: 'Vietnamese', native: 'Tiếng Việt', stream: 'vi-VN', asr: 'vi' },
  { code: 'tr', zh: '土耳其语', en: 'Turkish', native: 'Türkçe', stream: 'tr-TR', asr: 'tr' },
  { code: 'nl', zh: '荷兰语', en: 'Dutch', native: 'Nederlands', stream: 'nl-NL', asr: 'nl' }
]

export const language = (code: string): Language => LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0]

export const isCjk = (code: string): boolean => code === 'zh' || code === 'ja'
