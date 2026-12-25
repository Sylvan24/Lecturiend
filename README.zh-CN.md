<div align="center">

<img src="build/icon.svg" width="96" alt="Lecturiend 标志">

# Lecturiend

**听懂每一堂课。**<br>
实时语音识别与翻译，全部在你的设备上完成。

[English](README.md) | **简体中文**

[![许可证：MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![平台：Windows 11 x64](https://img.shields.io/badge/platform-Windows%2011%20x64-0078d4)
![版本：0.2.0-rc.1](https://img.shields.io/badge/version-0.2.0--rc.1-orange)

<img src="docs/images/live-zh.webp" width="860" alt="浅色主题下带说话人标注的实时双语字幕">

</div>

Lecturiend 是一款免费的 Windows 桌面应用，可在上课的同时完成语音识别与翻译。它采集麦克风或电脑正在播放的声音，显示双语字幕，标注说话人，也可以转写已有的音视频文件。所有模型均在本机运行：不需要账号，没有订阅和使用次数限制，模型下载完成后无需联网。

目前支持英语与简体中文双向识别和翻译。

> [!NOTE]
> 0.2.0-rc.1 是尚未发布的候选版本，目前没有公开下载，详见[安装](#安装)。

**目录：** [功能](#功能) | [技术亮点](#技术亮点) | [系统架构](#系统架构) | [模型](#模型) | [性能](#性能) | [系统要求](#系统要求) | [安装](#安装) | [快速开始](#快速开始) | [从源码构建](#从源码构建) | [隐私](#隐私) | [已知限制](#已知限制) | [文档](#文档)

## 功能

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | |
| --- | --- |
| **实时识别** | 文字随讲话逐词出现。一句话结束后，由更准确的模型重新识别，并一次性替换为定稿。 |
| **实时翻译** | 未说完的句子也会持续翻译。已确定的部分保持不变，不确定的结尾以浅色显示。 |
| **音频采集** | 现场课堂使用麦克风；网课、会议和视频使用电脑声音。 |
| **文件转写** | 支持 MP3、M4A、FLAC、WMA、WAV、Ogg、Opus、MP4、MKV、WebM、MOV、AVI，可单个或排队处理，可暂停，重启后可继续。源文件不会被修改。 |
| **说话人** | 自动标注说话人，可设置名字和角色，提供时间线；经用户登记的声音可在以后的课程中识别。 |
| **术语** | 内置六个学科术语表，支持导入 CSV 和 TXT，并可从 PDF、Word、PowerPoint 文件中提取术语。 |
| **悬浮字幕** | 始终置顶的字幕窗口，字号、颜色、透明度和行数可调，可设置鼠标穿透。 |
| **历史记录** | 全文搜索、编辑、与录音同步回放，并可重新进行更准确的转写，同时保留人工修改。 |
| **导出** | SRT、WebVTT、Word、纯文本、Markdown、CSV、JSON。 |
| **界面** | 中英文界面，浅色与深色主题，Mica 窗口材质，可选玻璃效果。 |

<table>
<tr>
<td width="50%"><img src="docs/images/history-zh.webp" alt="带说话人时间线和回放的字幕记录"><br><sub>带说话人时间线和同步回放的字幕记录</sub></td>
<td width="50%"><img src="docs/images/files-zh.webp" alt="音视频文件转写队列"><br><sub>多个音视频文件排队转写</sub></td>
</tr>
<tr>
<td><img src="docs/images/glossary-en.webp" alt="深色主题英文界面的术语表"><br><sub>术语表，深色主题，英文界面</sub></td>
<td><img src="docs/images/settings-zh.webp" alt="性能档位与模型设置"><br><sub>性能档位与模型管理</sub></td>
</tr>
</table>

<div align="center">
<img src="docs/images/floating-captions.webp" width="700" alt="悬浮字幕窗口"><br>
<sub>悬浮字幕。所有截图均来自实际运行的应用，所用课程音频为语音合成。</sub>
</div>

## 技术亮点

Lecturiend 不自行训练模型，而是将已公开的开源模型和推理库（见[模型](#模型)）与自行开发的原生组件、调度及恢复机制相结合。本节介绍的是后一部分工作。测量数据和被否决的方案记录在[研究日志](docs/RESEARCH.md)中。

### 混合流式语音识别

带缓存的流式模型以低延迟输出文字，且不会改写已输出的词。每句话结束后，离线模型利用完整上下文重新解码。如果精修结果为空、重复或与流式文本明显不符，则予以拒绝。讲话者长时间不停顿时，精修模型会在未完成的文本中探测句子边界，避免字幕过长。在处理器上识别中文时，仅当前两个模型结果不一致时才启用第三个模型。

### 原生增量翻译引擎

一条不断增长的字幕会被翻译多次，而每次译文的大部分内容与上一次相同。原生后端 [`lecturiend-translate`](native/lecturiend_translate.cpp) 以上一次译文为草稿，让模型每步最多验证 24 个 token，而不是重新生成。这是一种推测解码，其草稿来自字幕自身。该后端基于未经修改的 [llama.cpp](https://github.com/ggml-org/llama.cpp) 库；文件翻译使用 `llama-server`，它同时也是备用后端。在一次 100 秒的纯处理器测试中，解码步数由 903 降至 424。

### 基于声学证据约束的术语识别

在解码时直接提高术语概率，会写出并未说过的术语。Lecturiend 先进行不加权的解码，再在每个候选位置针对同一段音频比较“包含术语”和“不包含术语”两个完整假设。同一术语先前已确认的编码器特征可提供额外的声学证据。该方法以 transcribe.cpp [补丁](native/transcribe.patch)的形式实现，在未参与调参的讲座上将术语正确率由 57.9 % 提高到 77.4 %。

### 基于声音样本提示的说话人跟踪

说话人分离模型在每个音频块中都会重新编号。Lecturiend 在每个音频块之前加入各个已知说话人的短样本，使编号在整堂课中、重启后以及不同课程之间保持稳定。使用已登记的名字之前，还必须得到另一个独立声纹模型的确认；录音结束后会再次核对全部标注。

### 自适应计算调度

每次会话都根据实际空闲的内存与显存、已安装的模型以及以往会话的表现制定计划。电脑跟不上时，按重要性依次跳过可选工作，录音不受影响。内存不足以同时运行全部模型时，翻译在识别完成后进行。

### 能耗优化推理

译文草稿由新增词数而非定时器触发；静音时暂停识别；推理线程在请求之间不空转；电池模式减少可选工作。与增量翻译共同作用，在一次 100 秒的纯处理器测试中，处理器封装的额外功耗由 35.2 W 降至 23.8 W（各测一次）。

### 容错录音架构

录音在独立进程中运行，与识别之间仅通过磁盘上的音频文件连接。崩溃或无响应的进程会被替换，转写从最后一条已保存的字幕继续。未能录到的声音会以位置和时长的形式如实标出。

### 高吞吐文件转写

文件不经过实时流程。语音活动检测规划最长 28 秒的片段，精确模型在规划继续进行的同时成批解码，重叠片段在双方共有的词处拼接。多个独立的翻译上下文并行运行，处理下一个文件时模型无需重新加载。

### 数据完整性与恢复

字幕生成后立即保存。数据库结构升级前先创建副本，并在单个事务中完成；每天自动备份；设置以原子方式写入。重新转写的结果仅在完成后合并，包含人工修改的部分会被保留。

### 高效桌面渲染

长字幕采用虚拟化渲染，随声音变化的动画限制为每秒 15 帧，音量显示不触发组件树更新。在一次测量中，开启玻璃效果并持续显示字幕时，界面约占用 0.4 % 的 GPU。

## 系统架构

```mermaid
flowchart TB
  subgraph Sources["声音来源"]
    MIC[麦克风]
    SYS[电脑声音]
    FILE[音频或视频文件]
  end

  subgraph Input["音频输入 (lecturiend-helper, C)"]
    REC["录音进程<br/>WASAPI 采集"]
    DEC["文件解码<br/>Media Foundation、Ogg"]
  end

  WAV[("录音<br/>磁盘上的 WAV")]

  subgraph Engine["引擎进程"]
    VAD[语音活动检测]
    ASR[流式识别]
    REF["精修<br/>结合术语表"]
    SPK[说话人跟踪]
    TR[翻译控制]
  end

  MT["lecturiend-translate (C++)<br/>llama.cpp"]

  subgraph Main["主进程"]
    SES[会话控制与看门狗]
    DB[("SQLite")]
  end

  UI["主窗口与<br/>悬浮字幕"]

  MIC --> REC
  SYS --> REC
  FILE --> DEC
  REC --> WAV
  DEC --> WAV
  WAV --> VAD --> ASR
  ASR -->|已完成的句子| REF
  ASR -->|未完成的句子| TR
  REF --> TR
  TR <--> MT
  WAV --> SPK
  ASR --> SES
  TR --> SES
  SPK --> SES
  SES --> DB
  SES --> UI
```

录音进程将音频写入磁盘，引擎读取同一文件。因此未处理的音频保留在磁盘而非内存中，一个进程出错不会影响另一个。文件转写使用同一个原生组件，但在引擎中走独立的批处理流程。各进程、处理流程和设计决策见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（英文）。

**技术栈：** Electron、TypeScript、React、SQLite、C 与 C++，以及 [transcribe.cpp](https://www.npmjs.com/package/transcribe-cpp)（语音）、[llama.cpp](https://github.com/ggml-org/llama.cpp)（翻译）和 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)（声纹比较）。GPU 推理使用 Vulkan。

## 模型

以下模型均由第三方开发，由用户确认后从 Hugging Face 下载。每个文件都固定到具体提交，并以 SHA-256 校验。安装包不包含任何模型。

| 模型 | 用途 | 运行时 | 许可证 |
| --- | --- | --- | --- |
| Silero VAD 6.2 | 语音活动检测 | transcribe.cpp | MIT |
| Nemotron 3.5 ASR Streaming 0.6B（NVIDIA） | 流式识别 | transcribe.cpp | OpenMDW-1.1 |
| Cohere Transcribe 2.0 与 2.0 nano（Cohere Labs） | 精修与文件转写 | transcribe.cpp | Apache-2.0 |
| Qwen3-ASR 1.7B 与 0.6B（Qwen） | 中文精修 | transcribe.cpp | Apache-2.0 |
| Nemotron 3 Diarization（NVIDIA） | 说话人分离 | transcribe.cpp | OpenMDW-1.1 |
| 3D-Speaker CAM++（阿里巴巴） | 声纹比较 | sherpa-onnx | Apache-2.0 |
| Hy-MT3 7B 与 1.8B（腾讯） | 翻译 | llama.cpp | Apache-2.0 |

模型来源和全部随附组件的许可证见 [docs/LICENSES.md](docs/LICENSES.md)（英文）。

## 性能

所有数据均在**一台高性能笔记本**上测得（Core i9-13980HX、GeForce RTX 4080 Laptop 12 GB、Windows 11、接通电源）。它们只反映这台电脑和这些录音，不能用来预测其他硬件或其他课堂上的结果。

**实时，英语译中文。** 会议报告的前 60 秒（ACL 60/60 开发集），按正常速度播放，同时进行说话人跟踪。样本很短，只用于说明处理流程的表现，不代表一般错误率。

| 档位 | 实时文本 WER | 定稿 WER | 词语上屏延迟，中位数 | 最终译文延迟，中位数 / 第 95 百分位 | 额外功耗，处理器封装 + GPU |
| --- | --- | --- | --- | --- | --- |
| 均衡 | 5.0 % | 1.4 % | 113 ms | 218 / 361 ms | 3.7 + 7.0 W |
| 轻量 | 5.0 % | 1.4 % | 181 ms | 154 / 266 ms | 2.8 + 4.5 W |
| 无独立显卡 | 4.3 % | 1.4 % | 411 ms | 614 / 1422 ms | 25.6 + 0 W |

**文件，英语译中文，均衡档位。** 完整的真实会议报告录音，讲话者带有口音。

| 录音 | 时长 | 处理时间 | WER | 每小时音频的额外能耗 |
| --- | --- | --- | --- | --- |
| 开发集，用于调参 | 53 分钟 | 55 秒 | 4.0 % | 2.1 Wh |
| 评估集，未用于调参 | 53 分钟 | 54 至 66 秒 | 8.2 % | 2.0 至 2.4 Wh |

- **WER** 指与参考文本相比的词错误率。
- **最终译文延迟** 指从应用判定句子结束到显示最终译文的时间。
- **额外功耗与能耗** 指处理器封装和 GPU 高于空闲状态的部分，由硬件计数器读取，不包括屏幕、内存和电源，也不是整机功耗。单次读数的不确定度为 1 至 1.5 W。
- 第三行使用同一台笔记本的处理器测得，并非低配置电脑的实测结果。

音频条件较差时，识别准确率会下降。麦克风距离较远时错误率约增加一倍；在处理器上实时识别中文会议时，错误字符占 7 % 至 17 %。测量方法、更多结果和更正记录见 [docs/BENCHMARKS.md](docs/BENCHMARKS.md)（英文）。

## 系统要求

- Windows 11，64 位。未在 Windows 10 上测试。
- 建议 16 GB 内存。空闲内存不足时，翻译会推迟到识别完成后进行。
- 可选：显存不少于 4 GB 的 NVIDIA 显卡，驱动需支持 Vulkan。
- 模型占用 3 至 10 GB 磁盘空间，录音每小时约 110 MB。

应用根据显卡和当前空闲的内存、显存自动选择档位。

| 档位 | 空闲显存 | 下载量，英语课程 | 下载量，中文课程 |
| --- | --- | --- | --- |
| 高质量 | 约 10 GB；16 GB 及以上的显卡才会自动选择 | 7.7 GB | 9.9 GB |
| 均衡 | 约 6 GB | 4.5 GB | 6.6 GB |
| 轻量 | 约 4 GB | 2.6 GB | 3.5 GB |
| 无独立显卡 | 不需要；建议 16 GB 内存 | 2.6 GB | 3.5 GB |

开发和测试均在 Intel 处理器与 NVIDIA 显卡上进行。推理不使用集成显卡，AMD 硬件未经测试。

## 安装

候选版本尚未公开发布。拥有仓库访问权限的用户可以自行[构建安装包](#从源码构建)。正式发布后，安装包将出现在 [Releases](https://github.com/Sylvan24/Lecturiend/releases) 页面。

1. 将安装包的 SHA-256 与[发布说明](docs/releases/0.2.0-rc.1.md)中的值比对：

   ```powershell
   Get-FileHash .\Lecturiend-Setup-0.2.0-rc.1.exe
   ```

2. 运行安装包，不需要管理员权限。安装包没有代码签名，Windows SmartScreen 可能显示警告。无需关闭任何安全功能。
3. 选择课堂语言并下载模型。下载中断后可以继续。

卸载应用不会删除录音、字幕和模型。

## 快速开始

**现场课堂。** 选择“麦克风”，设置语言后点击“开始听课”。麦克风应尽量靠近讲话者。录音前请先获得许可。

**网课。** 选择“电脑声音”，然后播放课程、会议或视频。

**音视频文件。** 打开“历史记录”，点击“转写音视频文件”，或将文件拖入页面。

**悬浮字幕。** 听课时点击“打开悬浮字幕”。外观和鼠标穿透可在“设置”中调整。

**课后。** 在“历史记录”中搜索、回放或编辑。“重新精细转写”可得到更准确的结果，并保留你的修改。“导出”可生成字幕、文档或数据文件。

术语表、说话人、数据存储、备份和故障排查见[使用说明](docs/USER_GUIDE.zh-CN.md)。

## 从源码构建

需要 Windows 11 x64、Node.js 22.12 或更高版本、Git、CMake、Ninja 和 GCC（MinGW-w64）。

```powershell
git clone https://github.com/Sylvan24/Lecturiend.git
cd Lecturiend
npm ci
npm run setup
npm run dev
```

`npm run setup` 下载固定版本的 llama.cpp 并编译原生组件。`npm test` 运行单元测试，`npm run dist` 在 `release/` 中生成安装包。详见 [docs/BUILD.md](docs/BUILD.md) 和 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。

## 隐私

- 识别、翻译、说话人跟踪和术语提取均在本机进行。应用不包含遥测功能，不会上传录音、字幕、文档或声音样本。
- 只有下载模型和“检查更新”会访问网络，两者均由用户启动。
- 录音、字幕、术语表、声音样本和模型保存在用户选择的数据文件夹中。
- 仅在用户明确操作后才会登记声音。删除声音时，数据库文件和备份中的样本也会一并清除。
- 本地日志只包含技术信息，不包含字幕、标题和文件名。

数据未加密存储，能够访问该 Windows 账户的人均可读取。如需加密，请使用 BitLocker 等工具。安全问题的处理方式见 [SECURITY.md](SECURITY.md)（英文）。

## 已知限制

- 仅支持英语和简体中文。
- 多人同时说话时会加以标注，但不会分离文字。说话很少的人可能没有编号。
- 没有独立显卡时，较长中文句子的定稿和译文可能需要 2 至 5 秒。
- 尚未验证：使用真实麦克风完整听完一堂课、USB 与蓝牙设备的插拔、没有独立显卡的笔记本。确切状态见[发布检查清单](docs/RELEASE_CHECKLIST.md)（英文）。
- 恢复机制可以降低数据丢失的风险，但无法完全排除。重要录音请另行备份。

## 文档

| 用户文档 | 开发文档（英文） |
| --- | --- |
| [使用说明](docs/USER_GUIDE.zh-CN.md) | [系统架构](docs/ARCHITECTURE.md) |
| [更新日志](CHANGELOG.md)（英文） | [构建与发布](docs/BUILD.md) |
| [发布说明](docs/releases/0.2.0-rc.1.md) | [性能测试](docs/BENCHMARKS.md)与[研究日志](docs/RESEARCH.md) |
| [许可证](docs/LICENSES.md)（英文） | [参与贡献](CONTRIBUTING.md) |
| [安全策略](SECURITY.md)（英文） | [项目状态](docs/STATUS.md)与[已修复缺陷](docs/DEFECTS.md) |

## 许可证

源代码采用 [MIT 许可证](LICENSE)。模型和第三方组件适用[各自的许可证](docs/LICENSES.md)。

## 致谢

Lecturiend 基于 [transcribe.cpp](https://www.npmjs.com/package/transcribe-cpp)、[llama.cpp](https://github.com/ggml-org/llama.cpp)、[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、[miniaudio](https://github.com/mackron/miniaudio)、[PDF.js](https://github.com/mozilla/pdf.js)、[Electron](https://www.electronjs.org) 以及上述模型作者的工作。性能测量使用 ACL 60/60、AMI、FLEURS 和 AISHELL-4 数据集，这些数据不包含在本仓库中。

本项目在 Claude Opus 5.6 的协助下开发。
