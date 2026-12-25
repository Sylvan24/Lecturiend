import { strToU8, zipSync } from 'fflate'
import { speakerLabel } from '../shared/speakers'
import type { ExportFormat, Segment, SessionInfo, Speaker, UiLang } from '../shared/types'
import { toCues, type Cue } from './subtitles'

type Mode = 'both' | 'source' | 'target'

export function clock(ms: number, sep: string | null = null): string {
  const t = Math.max(0, Math.round(ms))
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  const hms = `${p(Math.floor(t / 3600000))}:${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)}`
  return sep === null ? hms : `${hms}${sep}${p(t % 1000, 3)}`
}

const lines = (s: Segment, mode: Mode): string[] =>
  (mode === 'source' ? [s.src] : mode === 'target' ? [s.tgt || s.src] : [s.src, s.tgt]).filter(Boolean)

const xml = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const csv = (s: string): string => {
  // Prevents formula injection: Excel evaluates cells that start with =, +, - or @.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return `"${safe.replace(/"/g, '""')}"`
}

function docx(info: SessionInfo, segs: Segment[], mode: Mode, who: (s: Segment) => string): Uint8Array {
  const run = (t: string, props = ''): string => `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${xml(t)}</w:t></w:r>`
  const para = (inner: string, after = 60): string => `<w:p><w:pPr><w:spacing w:after="${after}"/></w:pPr>${inner}</w:p>`
  const gray = '<w:color w:val="6B7A76"/><w:sz w:val="17"/>'
  const body = [
    para(run(info.title, '<w:b/><w:sz w:val="34"/>'), 80),
    para(run(new Date(info.startedAt).toLocaleString(), gray), 280),
    ...segs.flatMap((s) => {
      const l = lines(s, mode)
      return l.map((t, i) =>
        para(
          (i === 0 ? run(clock(s.t0) + '  ', gray) + (who(s) ? run(who(s) + '  ', '<w:b/><w:sz w:val="20"/>') : '') : '') + run(t, i === 0 && mode === 'both' ? '<w:color w:val="4A5A56"/><w:sz w:val="20"/>' : '<w:sz w:val="23"/>'),
          i === l.length - 1 ? 200 : 40
        )
      )
    })
  ].join('')
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  return zipSync({
    '[Content_Types].xml': strToU8(
      `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `${head}<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
    ),
    'word/document.xml': strToU8(
      `${head}<w:document ${ns}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1200" w:right="1200" w:bottom="1200" w:left="1200"/></w:sectPr></w:body></w:document>`
    )
  })
}

export function render(
  format: ExportFormat, info: SessionInfo, all: Segment[], mode: Mode, speakers: Speaker[] = [], lang: UiLang = 'zh'
): string | Uint8Array {
  const segs = all.filter((s) => s.src.trim() || s.tgt.trim())
  // A single unnamed speaker carries no information for the reader.
  const shown = speakers.length > 1 || speakers.some((s) => s.name || s.role)
  const who = (s: Segment): string => (shown ? speakerLabel(speakers, s.spk, lang) : '')
  const colon = lang === 'zh' ? '：' : ': '
  const text = (s: Segment): string[] => lines(s, mode).map((l, i) => (i === 0 && who(s) ? who(s) + colon : '') + l)
  const cues = (named: boolean): Cue[] => toCues(segs, (s) => lines(s, mode).map((l, i) => (named && i === 0 && who(s) ? who(s) + colon : '') + l))
  switch (format) {
    case 'srt':
      return cues(true).map((c, i) => `${i + 1}\r\n${clock(c.t0, ',')} --> ${clock(c.t1, ',')}\r\n${c.lines.join('\r\n')}\r\n`).join('\r\n')
    case 'vtt': {
      const voice = (s: Segment): string => (who(s) ? `<v ${xml(who(s))}>` : '')
      return 'WEBVTT\n\n' + cues(false).map((c) => `${clock(c.t0, '.')} --> ${clock(c.t1, '.')}\n${voice(c.segment)}${c.lines.map(xml).join('\n')}\n`).join('\n')
    }
    case 'txt':
      return `${info.title}\n\n` + segs.map((s) => `[${clock(s.t0)}] ${text(s).join('\n')}\n`).join('\n')
    case 'md':
      return `# ${info.title}\n\n` + segs.map((s) => `**${[clock(s.t0), who(s)].filter(Boolean).join(' ')}** ${lines(s, mode).join('  \n')}\n`).join('\n')
    case 'csv':
      // Excel requires the byte-order mark to detect UTF-8.
      return (
        `\ufeffstart,end,${shown ? 'speaker,' : ''}source,translation\r\n` +
        segs.map((s) => [clock(s.t0, '.'), clock(s.t1, '.'), ...(shown ? [csv(who(s))] : []), csv(s.src), csv(s.tgt)].join(',')).join('\r\n')
      )
    case 'json':
      return JSON.stringify(
        {
          ...info,
          speakers: speakers.map((s) => ({ id: s.id, label: speakerLabel(speakers, s.id, lang), name: s.name, role: s.role })),
          segments: segs.map(({ id, t0, t1, src, tgt, spk, mixed }) => ({ id, t0, t1, speaker: spk ?? null, severalSpeakers: mixed ?? false, src, tgt }))
        },
        null,
        2
      )
    case 'docx':
      return docx(info, segs, mode, who)
  }
}
