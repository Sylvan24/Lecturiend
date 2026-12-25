import { dialog } from 'electron'
import { getSettings } from './settings'

/** Native dialogs for situations without a page: application start and window close. */
const words = {
  zh: {
    folder: ['存放数据的磁盘未连接', '录音和字幕保存在：\n{x}\n\n请先接上这个磁盘，再点“重试”；也可以选择其他文件夹重新开始。原有数据没有被改动。'],
    newer: ['这些数据由更新版本的 Lecturiend 创建', '为避免丢失内容，这个版本不会打开它们。请安装最新版本。数据没有被改动。'],
    unavailable: ['暂时无法打开字幕数据库', '可能是磁盘已满、没有写入权限，或文件正被其他程序占用。数据没有被改动。\n\n{x}'],
    damaged: ['字幕数据库已损坏或丢失', '录音文件单独保存，不受影响。损坏的数据库会改名保留，不会删除。\n\n'],
    withCopy: ['', '可以恢复到 {x} 的备份。之后的录音会作为“未完成”的记录列出，可以重新转写。'],
    noCopy: ['', '没有可用的备份。可以新建数据库，已有的录音会作为“未完成”的记录列出，可以重新转写。'],
    renewed: ['已恢复', '损坏的数据库保留在：\n{x}'],
    failed: ['恢复没有成功', '所有文件都保持原样。\n\n{x}'],
    leave: ['正在记录课堂', '退出后会停止录音。已经录下的声音和字幕都会保存。'],
    retry: '重试', other: '选择其他文件夹', quit: '退出', restore: '从备份恢复', fresh: '新建数据库', ok: '好', stop: '停止并退出', stay: '继续记录'
  },
  en: {
    folder: ['The drive with your data is not connected', 'Recordings and transcripts are in:\n{x}\n\nConnect this drive and try again, or choose another folder to start afresh. The existing data has not been changed.'],
    newer: ['This data was made by a newer version of Lecturiend', 'To avoid losing anything, this version does not open it. Please install the latest version. Nothing has been changed.'],
    unavailable: ['The transcript database cannot be opened right now', 'The disk may be full, the folder may be read-only, or another program may be using the file. Nothing has been changed.\n\n{x}'],
    damaged: ['The transcript database is damaged or missing', 'Recordings are separate files and not affected. A damaged database is kept under another name, not deleted.\n\n'],
    withCopy: ['', 'It can go back to the copy of {x}. Later recordings are listed as incomplete, and you can transcribe them again.'],
    noCopy: ['', 'There is no copy. A new database can be made. Your recordings are then listed as incomplete, and you can transcribe them again.'],
    renewed: ['Restored', 'The damaged database is kept at:\n{x}'],
    failed: ['Restoring did not work', 'All files are as they were.\n\n{x}'],
    leave: ['A lecture is being recorded', 'If you quit, recording stops. The sound and captions so far are kept.'],
    retry: 'Try again', other: 'Choose another folder', quit: 'Quit', restore: 'Restore the copy', fresh: 'Make a new database', ok: 'OK', stop: 'Stop and quit', stay: 'Keep recording'
  }
} as const

type Words = (typeof words)['zh']
type Text = { [K in keyof Words]: Words[K] extends string ? never : K }[keyof Words]
type Button = { [K in keyof Words]: Words[K] extends string ? K : never }[keyof Words]

/** Shows a question. The last button corresponds to Escape. */
export async function ask(what: Text | [Text, Text], buttons: Button[], x = ''): Promise<Button> {
  const w = words[getSettings().uiLang]
  const [first, second] = Array.isArray(what) ? what : [what]
  const detail = w[first][1] + (second ? w[second][1] : '')
  const { response } = await dialog.showMessageBox({
    type: 'warning', title: 'Lecturiend', message: w[first][0], detail: detail.replace('{x}', x), buttons: buttons.map((b) => w[b]), defaultId: what === 'leave' ? 1 : 0, cancelId: buttons.length - 1, noLink: true
  })
  return buttons[response]
}
