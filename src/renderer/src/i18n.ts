import type { ErrorCode, UiLang } from '../../shared/types'

const zh = {
  live: '实时字幕', history: '历史记录', glossary: '术语表', settings: '设置',
  start: '开始听课', pause: '暂停', resume: '继续', stop: '结束', loading: '正在加载模型', stopping: '正在处理最后几句',
  micSource: '麦克风', loopbackSource: '电脑声音', followDefault: '跟随系统默认设备',
  emptyTitle: '准备好就开始',
  emptyMic: '将通过麦克风识别现场讲话。', emptyLoopback: '将识别这台电脑正在播放的声音，例如网课、会议或视频。',
  emptyOffline: '识别和翻译都在本机完成，断网也能用。',
  jumpLatest: '回到最新', overlayShow: '打开悬浮字幕', overlayHide: '关闭悬浮字幕',
  both: '双语', target: '仅译文', source: '仅原文', textSize: '字号', from: '讲话语言', to: '翻译为', swap: '交换语言',
  sameLang: '仅转写，不翻译', lag: '定稿延迟', behind: '处理积压 {n} 句',
  sessionTitle: '{date} 课堂', search: '搜索标题或字幕内容', noHistory: '还没有记录。结束一次听课后，完整的双语字幕会保存在这里。',
  noMatch: '没有找到包含“{q}”的记录。', export: '导出', delete: '删除', cancel: '取消', deleteConfirm: '删除“{name}”？字幕和录音会一并删除，无法恢复。',
  exported: '已导出', showFile: '在文件夹中显示', captionsN: '{n} 句', back: '返回', editHint: '双击文字即可修改', saved: '已保存', noAudio: '本次未保存录音',
  find: '在本次记录中查找', play: '播放', pauseAudio: '暂停播放',
  newGlossary: '新建术语表', importFile: '导入文件', importHint: '可导入 CSV、TXT 术语表，也可导入 PDF、Word、PowerPoint 课件来提取术语。课件只在本机读取，仅用于提高识别和翻译准确率。',
  own: '我的术语表', builtin: '内置学科术语', enabled: '启用', terms: '{n} 个术语', termSrc: '原文术语', termTgt: '指定译法（可留空）',
  addTerm: '添加术语', fillTranslations: '自动补全译法', filling: '正在翻译术语', save: '保存', name: '名称', reviewMaterial: '从课件中找到 {n} 个可能的术语。删掉不需要的，再保存。',
  noTermsFound: '没有从这个文件里找到术语。如果是扫描版 PDF，请先转换为带文字的版本。', noOwn: '还没有自己的术语表。上课前导入课件，专业词会识别得更准。',
  deleteGlossary: '删除术语表“{name}”？', tooMany: '启用的术语较多，识别时优先使用前 120 个，翻译时全部生效。',
  appearance: '外观', uiLang: '界面语言', theme: '主题', system: '跟随系统', light: '浅色', dark: '深色',
  performance: '性能与模型', perfAuto: '自动（推荐）', tierQuality: '高质量', tierBalanced: '均衡', tierLight: '轻量', tierCpu: '无独立显卡',
  tierQualityD: '需要约 11 GB 显存', tierBalancedD: '需要约 7.5 GB 显存', tierLightD: '需要约 4 GB 显存', tierCpuD: '用处理器运行，句子结束后再翻译',
  detected: '检测到 {gpu}，自动选择“{tier}”。', detectedCpu: '未检测到独立显卡，自动选择“{tier}”。',
  models: '离线模型', installed: '已下载', notInstalled: '未下载', download: '下载', remove: '移除', downloading: '正在下载', verifying: '正在校验',
  downloadAll: '下载所需模型（{size}）', remaining: '约剩 {t}', mirror: '优先使用国内镜像下载', needModels: '还需要下载 {size} 的离线模型，下载一次后可一直断网使用。',
  storage: '存储', dataDir: '数据文件夹', change: '更改', dataDirHint: '模型、录音和字幕都保存在这里。更改后会自动移动已有文件。', moving: '正在移动文件',
  record: '保存课堂录音', recordHint: '每小时约 110 MB。关闭后，字幕完成时会删除录音。录音前请确认已获得讲课者允许。',
  overlay: '悬浮字幕', opacity: '背景不透明度', lines: '显示句数', clickThrough: '鼠标穿透', clickThroughHint: '开启后点击会落到后面的窗口。需要移动字幕时请先关闭。', textColor: '文字颜色',
  about: '关于', version: '版本 {v}', checkUpdate: '检查更新', upToDate: '已是最新版本', newVersion: '有新版本 {v}', updateFailed: '无法连接更新服务器', openRelease: '前往下载',
  sourceCode: '源代码', licenses: '模型与许可', audio: '声音', lockedWhileRunning: '听课过程中不能更改。',
  welcome: '听懂每一堂课', welcomeSub: '实时识别讲话并翻译成你的语言。全部在这台电脑上运行，免费，不限时长。',
  setupLang: '课堂用什么语言？', setupModels: '下载离线模型', glass: '液态玻璃', glassHint: '控制栏使用透明折射效果。无独立显卡档位会自动关闭。', moveFailed: '没有移动：目标文件夹里已有其他录音，或无法写入。原来的数据没有改动。', readFailed: '无法读取这个文件。请确认它没有损坏或加密。', exportFailed: '导出失败。请确认文件没有被其他程序打开。', modelsReady: '模型已就绪，可以离线使用。', level: '运行档位', begin: '开始使用', overlayWaiting: '字幕会显示在这里', retry: '重试', diskFull: '磁盘空间不足。请在下方更换数据文件夹。',
  downloadFailed: '下载中断。已下载的部分会保留，重试时继续。', copy: '复制', copied: '已复制', close: '关闭', recordingOn: '录音中',
  speakers: '说话人', tellApart: '区分说话人', tellApartHint: '在字幕上标出是谁在说话。未命名的人只显示编号。', role: '角色', teacher: '老师', student: '学生', other: '其他人', noRole: '未设角色', edit: '编辑',
  likelyTeacher: '说话时间最长，可能是老师。', mergeInto: '其实是同一个人，合并到…', remember: '记住这个声音', remembered: '已记住', rememberName: '先填写名字，才能记住这个声音。',
  rememberHint: '保存约 8 秒声音样本，以后上课自动认出此人。样本只存在这台电脑上，可在“设置”中删除。请先征得本人同意。',
  noPeople: '还没有记住任何声音。在字幕中点说话人的名字，即可选择记住。', peopleHint: '以后上课会自动认出这些人。声音样本只保存在这台电脑上。', recognise: '识别{name}', deletePerson: '删除“{name}”的声音样本？以后不会再自动认出此人，已有字幕中的名字会保留。',
  timeline: '说话人时间线', onlySpeaker: '只看此人的发言', incomplete: '未完成', incompleteHint: '录音已完整保存，还有约 {t} 没有转写。', completeNow: '现在补全', completing: '正在补全，已处理 {p}%',
  later: '稍后补全', laterHint: '录音已保存。之后可在“历史记录”里继续转写。', catchingUp: '还有 {t} 待转写', alreadyRecording: '已经开始录音，加载完成后会从头转写。'
}

const en: typeof zh = {
  live: 'Live captions', history: 'History', glossary: 'Glossaries', settings: 'Settings',
  start: 'Start listening', pause: 'Pause', resume: 'Resume', stop: 'Finish', loading: 'Loading models', stopping: 'Finishing the last sentences',
  micSource: 'Microphone', loopbackSource: 'Computer audio', followDefault: 'Follow the system default',
  emptyTitle: 'Ready when you are',
  emptyMic: 'Your microphone will pick up the speaker in the room.', emptyLoopback: 'Lecturiend will listen to what this computer plays: online lectures, meetings or videos.',
  emptyOffline: 'Recognition and translation run on this computer, even without a network.',
  jumpLatest: 'Jump to latest', overlayShow: 'Open floating captions', overlayHide: 'Close floating captions',
  both: 'Both', target: 'Translation', source: 'Original', textSize: 'Text size', from: 'Spoken language', to: 'Translate to', swap: 'Swap languages',
  sameLang: 'Transcribe only', lag: 'Final after', behind: '{n} sentences behind',
  sessionTitle: 'Lecture {date}', search: 'Search titles and captions', noHistory: 'Nothing here yet. When you finish a session, the full bilingual transcript is kept here.',
  noMatch: 'No session contains “{q}”.', export: 'Export', delete: 'Delete', cancel: 'Cancel', deleteConfirm: 'Delete “{name}”? The transcript and the recording are removed for good.',
  exported: 'Exported', showFile: 'Show in folder', captionsN: '{n} captions', back: 'Back', editHint: 'Double-click text to edit it', saved: 'Saved', noAudio: 'No recording was kept',
  find: 'Find in this transcript', play: 'Play', pauseAudio: 'Pause',
  newGlossary: 'New glossary', importFile: 'Import file', importHint: 'Import a CSV or TXT term list, or a PDF, Word or PowerPoint file to pick terms from. Files are read on this computer and only used to improve recognition and translation.',
  own: 'My glossaries', builtin: 'Built-in subjects', enabled: 'On', terms: '{n} terms', termSrc: 'Term', termTgt: 'Translation (optional)',
  addTerm: 'Add term', fillTranslations: 'Fill in translations', filling: 'Translating terms', save: 'Save', name: 'Name', reviewMaterial: 'Found {n} likely terms in this file. Remove what you do not need, then save.',
  noTermsFound: 'No terms found in this file. If it is a scanned PDF, convert it to one with text first.', noOwn: 'No glossaries of your own yet. Import the slides before class to get technical words right.',
  deleteGlossary: 'Delete the glossary “{name}”?', tooMany: 'Many terms are on. Recognition uses the first 120; translation uses all of them.',
  appearance: 'Appearance', uiLang: 'Interface language', theme: 'Theme', system: 'System', light: 'Light', dark: 'Dark',
  performance: 'Performance and models', perfAuto: 'Automatic (recommended)', tierQuality: 'High quality', tierBalanced: 'Balanced', tierLight: 'Light', tierCpu: 'No graphics card',
  tierQualityD: 'Needs about 11 GB of video memory', tierBalancedD: 'Needs about 7.5 GB of video memory', tierLightD: 'Needs about 4 GB of video memory', tierCpuD: 'Runs on the processor; translates after each sentence',
  detected: 'Found {gpu}. Automatic uses “{tier}”.', detectedCpu: 'No dedicated graphics card found. Automatic uses “{tier}”.',
  models: 'Offline models', installed: 'Downloaded', notInstalled: 'Not downloaded', download: 'Download', remove: 'Remove', downloading: 'Downloading', verifying: 'Verifying',
  downloadAll: 'Download models ({size})', remaining: 'about {t} left', mirror: 'Prefer the mirror in China', needModels: '{size} of offline models are still needed. Download once, then use Lecturiend without a network.',
  storage: 'Storage', dataDir: 'Data folder', change: 'Change', dataDirHint: 'Models, recordings and transcripts live here. Existing files move along when you change it.', moving: 'Moving files',
  record: 'Keep a recording', recordHint: 'About 110 MB per hour. When off, the sound is deleted once the transcript is complete. Make sure the lecturer allows recording.',
  overlay: 'Floating captions', opacity: 'Background opacity', lines: 'Sentences shown', clickThrough: 'Click through', clickThroughHint: 'Clicks reach the window behind. Turn this off to move the captions.', textColor: 'Text colour',
  about: 'About', version: 'Version {v}', checkUpdate: 'Check for updates', upToDate: 'You have the latest version', newVersion: 'Version {v} is available', updateFailed: 'Could not reach the update server', openRelease: 'Go to download',
  sourceCode: 'Source code', licenses: 'Models and licences', audio: 'Audio', lockedWhileRunning: 'Cannot be changed while listening.',
  welcome: 'Follow every lecture', welcomeSub: 'Live speech recognition and translation into your language. Runs entirely on this computer, free, with no time limit.',
  setupLang: 'Which language is spoken in class?', setupModels: 'Download offline models', glass: 'Liquid glass', glassHint: 'Controls refract what is behind them. Always off without a graphics card.', moveFailed: 'Nothing was moved: the folder already holds other recordings or cannot be written to. Your data is unchanged.', readFailed: 'This file could not be read. Check that it is not damaged or encrypted.', exportFailed: 'Export failed. Check that the file is not open in another program.', modelsReady: 'The models are ready to use offline.', level: 'Performance level', begin: 'Get started', overlayWaiting: 'Captions appear here', retry: 'Try again', diskFull: 'Not enough disk space. Choose another data folder below.',
  downloadFailed: 'The download was interrupted. What you have is kept and continues when you try again.', copy: 'Copy', copied: 'Copied', close: 'Close', recordingOn: 'Recording',
  speakers: 'Speakers', tellApart: 'Tell speakers apart', tellApartHint: 'Shows who is talking. People without a name only get a number.', role: 'Role', teacher: 'Teacher', student: 'Student', other: 'Other', noRole: 'No role', edit: 'Edit',
  likelyTeacher: 'Talks the most, so this may be the teacher.', mergeInto: 'Same person as…', remember: 'Remember this voice', remembered: 'Remembered', rememberName: 'Enter a name first to remember this voice.',
  rememberHint: 'Keeps about 8 seconds of this voice to recognise the person in later lectures. It stays on this computer and can be deleted in Settings. Ask the person first.',
  noPeople: 'No voices remembered yet. Click a speaker’s name in the captions to remember one.', peopleHint: 'These people are recognised in later lectures. Voice samples stay on this computer.', recognise: 'Recognise {name}', deletePerson: 'Delete the voice sample of “{name}”? They will no longer be recognised. Names in existing transcripts stay.',
  timeline: 'Speaker timeline', onlySpeaker: 'Show only this speaker', incomplete: 'Incomplete', incompleteHint: 'The recording is safe. About {t} has not been transcribed.', completeNow: 'Complete now', completing: 'Completing, {p}% done',
  later: 'Complete later', laterHint: 'The recording is saved. Continue any time from History.', catchingUp: '{t} still to transcribe', alreadyRecording: 'Recording has started. It is transcribed from the beginning once loading is done.'
}

export type Key = keyof typeof zh

const errorsZh: Record<ErrorCode, string> = {
  'device-lost': '声音设备已断开，正在重新连接。',
  'device-open': '无法打开声音设备，正在重试。请检查它是否被禁用，或在下方换一个设备。',
  'model-missing': '所需的离线模型还没有下载。请到“设置”中下载。',
  'model-load': '模型加载失败。请关闭占用显存的程序，或在“设置”中选择更轻量的性能档位。',
  'translator-start': '翻译模块无法启动，目前只显示原文。请尝试更轻量的性能档位。',
  'translator-restart': '翻译模块刚刚重启，个别句子可能没有译文。',
  'engine-crash': '识别引擎出错，正在自动恢复。录音没有中断，漏掉的字幕会补上。',
  'slow-hardware': '电脑处理速度跟不上讲话。请关闭占用显卡的程序，或在“设置”中选择更轻量的性能档位。',
  'disk-write': '录音写入失败，字幕也会随之中断。请检查磁盘空间。',
  'silent-input': '一直没有听到声音。请确认选对了声音来源，并且设备没有静音。',
  'speakers-failed': '说话人区分已停止，字幕不受影响。',
  'recording-only': '识别引擎无法运行，但录音仍在继续。结束后可在“历史记录”里补全字幕。',
  'recorder-restart': '录音程序刚刚重启，可能缺失不到一秒的声音。',
  'cpu-fallback': '显卡无法正常工作，已改用处理器继续。字幕会慢一些。',
  'low-vram': '显卡内存被其他程序占用，本次使用较轻的模型。',
  'low-memory': '电脑空闲内存不足。现在只显示原文，译文会在停止后补上。',
  'was-slow': '上次这台电脑跟不上讲话，本次使用较轻的模型。可在“设置”中更改。'
}
const errorsEn: Record<ErrorCode, string> = {
  'device-lost': 'The audio device was disconnected. Reconnecting.',
  'device-open': 'The audio device cannot be opened; trying again. Check that it is enabled or pick another one below.',
  'model-missing': 'The offline models are not downloaded yet. Get them in Settings.',
  'model-load': 'The models could not be loaded. Close programs that use video memory, or pick a lighter performance level in Settings.',
  'translator-start': 'Translation could not start, so only the original is shown. Try a lighter performance level.',
  'translator-restart': 'Translation was restarted. A sentence may be missing its translation.',
  'engine-crash': 'The recognition engine failed and is restarting. Recording goes on, and missing captions will be filled in.',
  'slow-hardware': 'This computer cannot keep up. Close programs that use the graphics card, or pick a lighter performance level in Settings.',
  'disk-write': 'The recording cannot be written, which also stops the captions. Check free disk space.',
  'silent-input': 'No sound so far. Check the audio source and make sure the device is not muted.',
  'speakers-failed': 'Speakers are no longer told apart. Captions are not affected.',
  'recording-only': 'Recognition cannot run, but recording continues. Complete the transcript from History afterwards.',
  'recorder-restart': 'The recorder was restarted. Less than a second of sound may be missing.',
  'cpu-fallback': 'The graphics card is not working properly, so the processor has taken over. Captions will be slower.',
  'low-vram': 'Other programs hold most of the graphics memory, so this session uses lighter models.',
  'low-memory': 'This computer is short of free memory. You see the original text now; the translation follows after you stop.',
  'was-slow': 'This computer could not keep up last time, so this session uses lighter models. You can change this in Settings.'
}

export type T = (k: Key, vars?: Record<string, string | number>) => string

export const translator =
  (lang: UiLang): T =>
  (k, vars) =>
    (lang === 'zh' ? zh : en)[k].replace(/\{(\w+)\}/g, (_, v: string) => String(vars?.[v] ?? ''))

export const errorText = (lang: UiLang, c: ErrorCode): string => (lang === 'zh' ? errorsZh : errorsEn)[c]
