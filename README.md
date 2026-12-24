# Lecturiend

**听懂每一堂课。** 免费、完全离线的实时课堂识别与同声翻译，适用于 Windows 11。

[English](#english) · [下载安装包](https://github.com/Sylvan24/Lecturiend/releases/latest) · [架构](docs/ARCHITECTURE.md) · [性能测试](docs/BENCHMARKS.md) · [研发日志](docs/RESEARCH.md) · [开发状态](docs/STATUS.md)

![实时双语字幕](docs/images/live.png)

- **全部在本机运行。** 不需要账号、API Key 或订阅，没有时长限制。模型下载完成后可以断网使用。
- **边听边出字幕。** 原文随讲话逐词出现，一句话说完后自动校正并定稿，译文同步更新。
- **两种实时声音来源。** 识别电脑正在播放的声音（网课、会议、视频）或麦克风（现场听课）。
- **转写音视频文件。** 拖入 MP3、M4A、WAV、FLAC、MP4、MKV、MOV、WebM 等文件，一次可选多个。支持暂停，程序或电脑意外关闭后可从断点继续，原文件不会被修改。
- **分清谁在说话。** 自动区分不同说话人，可命名、标为老师或学生、合并、筛选；经你确认后可在以后的课上认出同一个人。声音样本只存在本机，可随时删除。
- **录音不怕崩溃。** 录音与识别分开运行，识别出错或电脑太慢时录音照常，缺的字幕可以事后补全。
- **悬浮字幕。** 始终置顶，字号、行数、颜色、透明度可调，可让鼠标穿透。
- **术语表。** 内置六个学科，可导入 CSV 或 TXT 术语表，也可从 PDF、Word、PowerPoint 课件提取术语。
- **课后回看。** 搜索、编辑、对照录音回放，导出 SRT、WebVTT、Word、TXT、Markdown、CSV、JSON。

目前专注英语与简体中文互译。

## 安装

> 0.1.0 尚未发布安装包，目前请从源码构建。

1. 从 [Releases](https://github.com/Sylvan24/Lecturiend/releases/latest) 下载 `Lecturiend-Setup-*.exe` 并运行，可以选择安装位置。
   安装包没有代码签名，Windows 可能提示“已保护你的电脑”，点“更多信息”再点“仍要运行”。
2. 首次启动时选择语言，点击下载模型。国内网络可勾选镜像。
3. 点“开始听课”。

| 档位 | 建议显存 | 模型下载 |
| --- | --- | --- |
| 高质量 | 16 GB 以上 | 7.7 GB |
| 均衡 | 8 GB | 4.5 GB |
| 轻量 | 4 GB 以上 | 3.9 GB |
| 无独立显卡 | 不需要，内存建议 16 GB | 3.9 GB |

程序会按显卡、开课时的空闲显存和内存自动选择档位，也可以手动指定；12 GB 显存能运行高质量档，但默认选均衡。显卡驱动需要支持 Vulkan。录音前请确认讲课者和学校允许。

## 从源码构建

需要 Node.js 22.12 以上，以及 gcc（MinGW-w64）或 Visual Studio C++ 工具。

```powershell
npm ci
npm run setup
npm run dev
```

`npm run dist` 生成安装包，`npm test` 运行测试。

## English

Lecturiend turns lectures into live bilingual captions on your own Windows 11 PC. Speech recognition and translation both run
locally: no account, no API key, no time limit, and no network after the models are downloaded. It listens to system audio or a
microphone, or transcribes audio and video files, shows captions in the app and in a floating window, tells speakers apart, uses glossaries and terms taken from your slides, and keeps
searchable transcripts that you can edit, replay and export. The spoken languages are English and Chinese, and so are those of the interface.

Download the installer from [Releases](https://github.com/Sylvan24/Lecturiend/releases/latest). It is not code-signed, so
Windows SmartScreen may ask for confirmation.

## 许可 / Licences

Code: [MIT](LICENSE). Models are downloaded from Hugging Face under their own licences:
[Silero VAD](https://github.com/snakers4/silero-vad) (MIT), NVIDIA Nemotron 3.5 ASR Streaming and
Nemotron 3 Diarization (OpenMDW-1.1), [Cohere Transcribe 2.0](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf) and its [nano](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) version, 3D-Speaker CAM++ and Tencent Hy-MT3 (Apache-2.0). They run on
[Transcribe.cpp](https://www.npmjs.com/package/transcribe-cpp), [llama.cpp](https://github.com/ggml-org/llama.cpp) and
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx). Test audio comes from the ACL 60/60 set, the AMI corpus, FLEURS
(all CC BY 4.0) and AISHELL-4 (Apache-2.0) and is not part of this repository.
