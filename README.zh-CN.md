<div align="center">

<img src="build/icon.svg" width="96" alt="Lecturiend 标志">

# Lecturiend

**听懂每一堂课。**<br>
实时语音识别与翻译，全部在你的设备上完成。

[English](README.md) | **简体中文**

[![许可证：MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![平台：Windows 11 x64](https://img.shields.io/badge/platform-Windows%2011%20x64-0078d4)
![版本：0.6.0](https://img.shields.io/badge/version-0.6.0-blue)

<img src="docs/images/live-zh.webp" width="860" alt="浅色主题下带说话人标注的实时双语字幕">

</div>

**外语课，边上边听懂。** Lecturiend 在你自己的电脑上把老师的话实时变成双语字幕：不用云端，不用账号，不用订阅，没有时长限制。

<div align="center">

| 0.1 秒 | 0.2 秒 | 55 秒 | 0 |
| :---: | :---: | :---: | :---: |
| 话音落下到文字上屏 | 句子说完到译文定稿 | 转写并翻译 53 分钟录音 | 时长配额，音频上传 |

<sub>在一台高性能笔记本（RTX 4080 Laptop）上实测，英译中，前两项为中位数。[测试条件与其他硬件](#性能)</sub>

</div>

> [!NOTE]
> 目前支持英语与简体中文双向识别和翻译。

**目录：** [为什么选 Lecturiend](#为什么选-lecturiend) | [功能](#功能) | [技术亮点](#技术亮点) | [系统架构](#系统架构) | [模型](#模型) | [性能](#性能) | [系统要求](#系统要求) | [安装](#安装) | [快速开始](#快速开始) | [从源码构建](#从源码构建) | [隐私](#隐私) | [已知限制](#已知限制) | [文档](#文档)

## 为什么选 Lecturiend

只专注一件事：让你听懂一堂 90 分钟的中文或英文课。

| | **Lecturiend** | Windows 实时辅助字幕 | Buzz | Otter 免费版 |
| --- | --- | --- | --- | --- |
| 费用与限制 | **免费，不限时长** | 系统自带 | 免费，不限时长 | 每月 300 分钟，每次 30 分钟 |
| 音频不离开电脑 | **是** | 是 | 是 | 否，云端服务 |
| 英译中实时翻译 | **内置，离线可用** | 需要 Copilot+ PC | 需另接 AI 服务或自建本地模型服务 | 未列出 |
| 实时翻译的硬件要求 | **4 GB 显存的 NVIDIA 显卡，或仅用处理器** | Copilot+ PC | 取决于所接服务 | 不限，需联网 |
| 采集电脑声音 | **一键切换** | 支持 | 需安装虚拟声卡 | 未列出；可加入线上会议 |
| 区分说话人 | **实时标注，记住已登记的声音** | 未说明 | 用于文件 | 支持 |
| 从自己的课件提取术语 | **PDF、Word、PowerPoint** | 未说明 | 手动填写提示词 | 付费版提供团队词汇表 |
| 专业词库 | **21 个学科，一键下载** | 未说明 | 未说明 | 未列出 |
| 课后的字幕与录音 | **搜索、回放、编辑，7 种导出格式** | 不保存字幕 | 搜索、回放、编辑，多种格式 | 回放，可导出 TXT 和 MP3 |

<sub>依据（2026 年 12 月 25 日查阅）：[微软支持](https://support.microsoft.com/en-us/accessibility/windows/use-live-captions-to-better-understand-audio)、[Buzz](https://github.com/chidiwilliams/buzz) 及其[文档](https://chidiwilliams.github.io/buzz/)、[Otter 价格页](https://otter.ai/pricing)。“未说明”和“未列出”指这些页面没有提到该功能。未对各产品做横向性能测试。</sub>

**以下情况更适合选别的产品：** 需要两种以上语言（Windows 实时辅助字幕可将 40 多种语言译成英文、27 种译成中文，Buzz 支持 Whisper 的全部语言）；使用 macOS 或 Linux（Buzz）；团队共享笔记（Otter）。

## 功能

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | |
| --- | --- |
| **实时识别** | 文字随讲话逐词出现。一句话结束后，由更准确的模型重新识别，并一次性替换为定稿。 |
| **实时翻译** | 未说完的句子也会持续翻译。已确定的部分保持不变，不确定的结尾以浅色显示。 |
| **音频采集** | 现场课堂使用麦克风；网课、会议和视频使用电脑声音。 |
| **文件转写** | 支持 MP3、M4A、FLAC、WMA、WAV、Ogg、Opus、MP4、MKV、WebM、MOV、AVI，可单个或排队处理，可暂停，重启后可继续。源文件不会被修改。 |
| **说话人** | 自动标注说话人，可设置名字和角色，提供时间线；经用户登记的声音可在以后的课程中识别。 |
| **术语** | 21 个学科的专业词库，一键从发布机构下载；内置六个精选术语表；支持导入 CSV、TXT，并可从 PDF、Word、PowerPoint 课件中提取术语。 |
| **悬浮字幕** | 始终置顶的字幕窗口，字号、颜色、透明度和行数可调，可设置鼠标穿透。 |
| **历史记录** | 全文搜索、编辑、与录音同步回放，并可重新进行更准确的转写，同时保留人工修改。 |
| **导出** | SRT、WebVTT、Word、纯文本、Markdown、CSV、JSON。 |
| **功耗显示** | 显示处理器和显卡的实测功率，以及 Lecturiend 增加功耗的估算值。 |
| **硬件加速显示** | 列出每个模型实际使用的设备、指令集和线程数；线程按识别到的处理器分配。 |
| **更新** | 在软件内下载新版本，核对签名并经确认后安装。运行模型的引擎可单独更新，启用前先试运行，可随时换回。 |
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

| | 你能感受到的 | 背后的做法 |
| --- | --- | --- |
| **两个模型一起听** | **0.1 秒**出字，句子说完自动校正一次：测试片段词错误率 **5.0 % → 1.4 %** | 流式模型负责快，离线模型重新解码每个完整句子，证据充分的修改才会采用 |
| **边讲边译** | 译文随句子生长，说完 **0.2 秒**定稿，定稿只取决于最终原文 | 基于 llama.cpp 自研 C++ 后端：以上一版译文为草稿，模型每步最多验证 24 个 token，**解码步数减少 53 %** |
| **术语靠证据，不靠猜** | 未见过的讲座中，术语正确率 **57.9 % → 77.4 %** | 对同一段音频分别按“有这个术语”和“没有”解码，声音支持才写入 |
| **没有独立显卡也能用** | 仅靠处理器即可实时字幕加翻译（在高性能处理器上停用显卡测得） | 增量翻译与静音检测，让处理器额外功耗**从 35 W 降到 24 W** |
| **轻装上阵的 CUDA** | NVIDIA 显卡可选装 **82 MB** 组件，无需 CUDA Toolkit；出错时自动改用 Vulkan，听课不中断 | 自研矩阵运算代替庞大的 cuBLAS，去掉用不到的内核，运行时静态链接 |
| **一小时录音约一分钟** | **53 分钟**录音 **55 秒**完成转写和翻译 | 批量解码，重叠片段按相同词拼接，多路并行翻译 |
| **记得住声音** | 课间休息、重启甚至下一堂课，“老师”还是“老师” | 每段音频前附上声音样本，另一个模型同意后才显示名字 |
| **识别崩溃，录音不断** | 强制结束识别进程后 **5.5 秒**字幕恢复，录音完整 | 录音在独立进程中运行，与识别之间只通过磁盘上的音频文件连接 |
| **你的修改不会丢** | 重新精细转写后，手动改过的内容仍保留 | 结果完整后才合并，已编辑的部分保持不变 |

Lecturiend 不自行训练模型，而是把[已公开的模型](#模型)与自研原生组件结合起来。实现原理见[系统架构](docs/ARCHITECTURE.md)，每个数字的测试条件见[性能测试](docs/BENCHMARKS.md)（均为英文）。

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

  subgraph Bundle["引擎包，可单独更新"]
    MT["lecturiend-translate (C++)<br/>llama.cpp"]
    SL["语音库<br/>transcribe.cpp"]
  end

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
  ASR <--> SL
  REF <--> SL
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

| 模型 | 用途 | 运行时 |
| --- | --- | --- |
| Silero VAD 6.2 | 语音活动检测 | transcribe.cpp |
| Nemotron 3.5 ASR Streaming 0.6B（NVIDIA） | 流式识别 | transcribe.cpp |
| Cohere Transcribe 2.0 与 2.0 nano（Cohere Labs） | 精修与文件转写 | transcribe.cpp |
| Qwen3-ASR 1.7B 与 0.6B（Qwen） | 中文精修 | transcribe.cpp |
| Nemotron 3 Diarization（NVIDIA） | 说话人分离 | transcribe.cpp |
| 3D-Speaker CAM++（阿里巴巴） | 声纹比较 | sherpa-onnx |
| Hy-MT3 7B 与 1.8B（腾讯） | 翻译 | llama.cpp |

模型、词库和全部随附组件的来源与许可证见 [docs/LICENSES.md](docs/LICENSES.md)（英文）。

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
- **CUDA：** 以上数据用 Vulkan 测得。安装可选的 CUDA 组件后，同一块显卡上各语音模型的单独运算时间缩短 22 % 至 33 %，实时听课每小时音频的额外能耗从 10.1 Wh 降到 8.9 Wh。最终译文的等待时间变化不大，因为它主要取决于判断句子何时结束。
- **中英混说：** 0.5.0 将两段中英混说录音的错误率从约 18 % 降到约 13 %、从 17 % 至 27 %（多次运行）降到约 9 %；单一语言的录音变化不超过半个百分点。
- **字幕更稳：** 在 13 段未用于调试参数的录音中，一句话说完之前每显示 1 个字符，0.6.0 平均擦掉重写 0.29 个，0.5.0 为 0.38 个。平均错误率没有变化（14.5 % 和 14.4 %）。没有独立显卡时，字幕不比以前更稳。

音频条件较差时，识别准确率会下降。麦克风距离较远时错误率约增加一倍；在处理器上实时识别中文会议时，错误字符占 7 % 至 17 %。测量方法和更多结果见 [docs/BENCHMARKS.md](docs/BENCHMARKS.md)（英文）。

## 系统要求

- Windows 11，64 位。未在 Windows 10 上测试。
- 建议 16 GB 内存。空闲内存不足时，翻译会推迟到识别完成后进行。
- 可选：显存不少于 4 GB 的 NVIDIA 显卡，驱动需支持 Vulkan。可选的 CUDA 组件需要 GeForce RTX 20 或更新的显卡，以及 580 或更新版本的驱动。
- 模型占用 3 至 10 GB 磁盘空间，录音每小时约 110 MB。

应用根据显卡和当前空闲的内存、显存自动选择档位。

| 档位 | 空闲显存 | 下载量，英语课程 | 下载量，中文课程 |
| --- | --- | --- | --- |
| 高质量 | 约 10 GB；16 GB 及以上的显卡才会自动选择 | 7.7 GB | 9.9 GB |
| 均衡 | 约 5.6 GB；处理文件时 6.4 GB | 4.5 GB | 6.6 GB |
| 轻量 | 约 3.3 GB | 2.6 GB | 3.5 GB |
| 无独立显卡 | 不需要；建议 16 GB 内存 | 2.6 GB | 3.5 GB |

开发和测试均在 Intel 处理器与 NVIDIA 显卡上进行。推理不使用集成显卡，AMD 硬件未经测试。

## 安装

1. 从 [Releases](https://github.com/Sylvan24/Lecturiend/releases/tag/v0.6.0) 下载 `Lecturiend-Setup-0.6.0.exe`。
2. 将安装包的 SHA-256 与[发布说明](docs/releases/0.6.0.md)中的值比对：

   ```powershell
   Get-FileHash .\Lecturiend-Setup-0.6.0.exe
   ```

3. 运行安装包，不需要管理员权限。安装包没有代码签名，Windows SmartScreen 可能显示警告。无需关闭任何安全功能。
4. 选择课堂语言并下载模型。下载中断后可以继续。

卸载应用不会删除录音、字幕和模型。

## 快速开始

**现场课堂。** 选择“麦克风”，设置语言后点击“开始听课”。麦克风应尽量靠近讲话者。录音前请先获得许可。

**网课。** 选择“电脑声音”，然后播放课程、会议或视频。

**音视频文件。** 打开“历史记录”，点击“转写音视频文件”，或将文件拖入页面。

**悬浮字幕。** 听课时点击“打开悬浮字幕”。外观和鼠标穿透可在“设置”中调整。

**课后。** 在“历史记录”中搜索、回放或编辑。“重新精细转写”可得到更准确的结果，并保留你的修改。“导出”可生成字幕、文档或数据文件。

术语表、说话人、数据存储、备份和故障排查见[使用说明](docs/USER_GUIDE.zh-CN.md)。

## 从源码构建

需要 Windows 11 x64、Node.js 22.18 或更高版本、Git、CMake、Ninja 和 GCC（MinGW-w64）。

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
- 只有下载模型、词库、更新和“检查更新”会访问网络，均由用户启动。可在设置中开启启动时检查和自动下载更新，默认关闭。
- 录音、字幕、术语表、声音样本和模型保存在用户选择的数据文件夹中。
- 仅在用户明确操作后才会登记声音。删除声音时，数据库文件和备份中的样本也会一并清除。
- 本地日志只包含技术信息，不包含字幕、标题和文件名。

数据未加密存储，能够访问该 Windows 账户的人均可读取。如需加密，请使用 BitLocker 等工具。

## 已知限制

- 仅支持英语和简体中文。
- 多人同时说话时会加以标注，但不会分离文字。说话很少的人可能没有编号。
- 没有独立显卡时，较长中文句子的定稿和译文可能需要 2 至 5 秒。
- 尚未验证：使用真实麦克风完整听完一堂课、USB 与蓝牙设备的插拔、没有独立显卡的笔记本。
- 恢复机制可以降低数据丢失的风险，但无法完全排除。重要录音请另行备份。

## 文档

| 用户文档 | 开发文档（英文） |
| --- | --- |
| [使用说明](docs/USER_GUIDE.zh-CN.md) | [系统架构](docs/ARCHITECTURE.md) |
| [更新日志](CHANGELOG.md)（英文） | [构建与发布](docs/BUILD.md) |
| [发布说明](docs/releases/0.6.0.md) | [性能测试](docs/BENCHMARKS.md) |
| [许可证](docs/LICENSES.md)（英文） | [引擎更新](docs/ENGINE.md)，[发布指南](docs/ENGINE_RELEASE.zh-CN.md)（中文） |
| | [参与贡献](CONTRIBUTING.md) |

## 许可证

源代码采用 [MIT 许可证](LICENSE)。模型和第三方组件适用[各自的许可证](docs/LICENSES.md)。

## 致谢

Lecturiend 基于 [transcribe.cpp](https://www.npmjs.com/package/transcribe-cpp)、[llama.cpp](https://github.com/ggml-org/llama.cpp)、[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、[miniaudio](https://github.com/mackron/miniaudio)、[PDF.js](https://github.com/mozilla/pdf.js)、[Electron](https://www.electronjs.org) 以及上述模型作者的工作。性能测量使用 ACL 60/60、AMI、FLEURS 和 AISHELL-4 数据集，这些数据不包含在本仓库中。

本项目在 Claude Opus 5.6 的协助下开发。
