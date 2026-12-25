<div align="center">

<img src="build/icon.svg" width="96" alt="Lecturiend logo">

# Lecturiend

**Understand every lecture.**<br>
Real-time speech intelligence, entirely on your device.

**English** | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Platform: Windows 11 x64](https://img.shields.io/badge/platform-Windows%2011%20x64-0078d4)
![Version: 0.2.0-rc.1](https://img.shields.io/badge/version-0.2.0--rc.1-orange)

<img src="docs/images/live-en.webp" width="860" alt="Live bilingual captions with speaker labels in the dark theme">

</div>

Lecturiend is a free Windows desktop application that transcribes and translates lectures while they are being given. It
listens to a microphone or to the sound of the computer, displays bilingual captions, labels speakers, and transcribes
existing audio and video files. All models run locally. There is no account, no subscription and no usage limit, and no
network connection is required once the models have been downloaded.

The supported languages are English and Simplified Chinese, in both directions.

> [!NOTE]
> Version 0.2.0-rc.1 is a release candidate that has not been published. No public download is available yet; see
> [Installation](#installation).

**Contents:** [Features](#features) | [Technical highlights](#technical-highlights) | [Architecture](#architecture) |
[Models](#models) | [Performance](#performance) | [Requirements](#requirements) | [Installation](#installation) |
[Quick start](#quick-start) | [Building from source](#building-from-source) | [Privacy](#privacy) |
[Limitations](#limitations) | [Documentation](#documentation)

## Features

| | |
| --- | --- |
| **Live recognition** | Text appears word by word while the speaker is talking. When a sentence ends, a more accurate model transcribes it again and the final text replaces the draft once. |
| **Live translation** | Unfinished sentences are translated continuously. Confirmed parts stay in place, and the uncertain end is dimmed. |
| **Audio capture** | Microphone for lectures in the room, system audio for online lectures, meetings and videos. |
| **File transcription** | MP3, M4A, FLAC, WMA, WAV, Ogg, Opus, MP4, MKV, WebM, MOV and AVI, individually or in a queue. Jobs can be paused and continue after a restart. Source files are never modified. |
| **Speakers** | Automatic speaker labels, names and roles, a timeline, and optional recognition of enrolled voices in later lectures. |
| **Terminology** | Six built-in subject glossaries, CSV and TXT import, and term extraction from PDF, Word and PowerPoint files. |
| **Floating captions** | An always-on-top caption window with adjustable size, color, opacity and number of lines, and optional click-through. |
| **History** | Full-text search, editing, synchronized playback, and a second, more accurate transcription that preserves manual edits. |
| **Export** | SRT, WebVTT, Word, plain text, Markdown, CSV and JSON. |
| **Interface** | English and Chinese, light and dark themes, Mica window material and optional glass effects. |

<table>
<tr>
<td width="50%"><img src="docs/images/history-en.webp" alt="Transcript with speaker timeline and playback"><br><sub>Transcript with speaker timeline and synchronized playback</sub></td>
<td width="50%"><img src="docs/images/files-en.webp" alt="Queue of audio and video files"><br><sub>Transcription of several audio and video files</sub></td>
</tr>
<tr>
<td><img src="docs/images/glossary-zh.webp" alt="Glossaries in the light theme with Chinese interface"><br><sub>Glossaries, light theme, Chinese interface</sub></td>
<td><img src="docs/images/settings-en.webp" alt="Settings with performance level and models"><br><sub>Performance level and model management</sub></td>
</tr>
</table>

<div align="center">
<img src="docs/images/floating-captions.webp" width="700" alt="Floating caption window"><br>
<sub>Floating captions. All screenshots show the running application with a synthetic lecture.</sub>
</div>

## Technical highlights

Lecturiend does not train its own models. It combines published open models and inference libraries (see [Models](#models))
with its own native components, scheduling and recovery logic. This section describes that work. Measurements and rejected
approaches are documented in the [research log](docs/RESEARCH.md).

### Hybrid streaming speech recognition

A cache-aware streaming model supplies text with low latency and never revises a word. An offline model then decodes each
finished sentence with full context. Refined text that is empty, repetitive or inconsistent with the stream is rejected. When
a speaker does not pause, the refinement model probes the open text for sentence ends, so that captions remain short. For
Chinese on a processor, a third model is consulted only for sentences on which the other two disagree.

### Native incremental translation engine

A growing caption is translated many times, and most of each translation is identical to the previous one. The native backend
[`lecturiend-translate`](native/lecturiend_translate.cpp) uses the previous translation as a draft and lets the model verify up
to 24 tokens per step instead of generating them again. It is a form of speculative decoding whose draft comes from the
caption itself. It is built on the unmodified libraries of [llama.cpp](https://github.com/ggml-org/llama.cpp), and `llama-server`
serves files and acts as the fallback. In a 100 s processor-only test, the number of decoding steps fell from 903 to 424.

### Evidence-constrained terminology recognition

Boosting glossary terms during decoding also inserts terms that were not spoken. Lecturiend decodes without boosting, then
scores two complete hypotheses at each candidate position, with and without the term, against the same audio. Encoder frames of
earlier confirmed instances provide additional acoustic evidence. The method is implemented as a
[patch](native/transcribe.patch) for transcribe.cpp and raised the share of correct glossary terms on unseen lectures from
57.9 to 77.4 %.

### Sample-prompted speaker tracking

A diarization model numbers speakers anew in every block of audio. Lecturiend prepends a short voice sample of each known
speaker to every block, which keeps identities stable over a whole lecture, across restarts and between sessions. An independent
voice model must agree before an enrolled name is applied, and all attributions are verified once more at the end.

### Adaptive compute scheduling

Every session is planned from the memory that is actually free, the installed models and the results of earlier sessions. When
the computer falls behind, optional work is skipped in order of importance and the recording continues unaffected. If memory is
insufficient for all models, translation starts after recognition has finished.

### Energy-aware inference

Drafts follow the number of new words rather than a timer, recognition is suspended in silence, inference threads do not spin
between requests, and battery mode reduces optional work. Together with incremental translation, this lowered the additional
processor package power in a 100 s processor-only test from 35.2 to 23.8 W (one run each).

### Fault-tolerant recording architecture

Recording runs in its own process and shares nothing with recognition except the audio file on disk. Processes that crash or
stop responding are replaced, and transcription resumes after the last saved caption. Audio that could not be recorded is
reported as a gap with position and duration.

### High-throughput file transcription

Files bypass the live pipeline. Voice activity detection plans segments of up to 28 s, the accurate model decodes them in
batches while planning continues, and overlapping segments are joined at a word that both contain. Several independent
translation contexts run in parallel, and models remain loaded between files.

### Data integrity and recovery

Captions are saved as soon as they are created. Schema migrations run in a single transaction after the database has been copied, a
backup is created daily, and settings are written atomically. A second transcription is merged only when it is complete, and sections
that contain manual edits are preserved.

### Efficient desktop rendering

Long transcripts are virtualized, voice-driven motion is limited to 15 frames per second, and the audio meter bypasses the
component tree. In one measurement, the interface used about 0.4 % of the GPU while captions were running with
glass effects enabled.

## Architecture

```mermaid
flowchart TB
  subgraph Sources
    MIC[Microphone]
    SYS[System audio]
    FILE[Audio or video file]
  end

  subgraph Input["Audio input (lecturiend-helper, C)"]
    REC["Recorder process<br/>WASAPI capture"]
    DEC["File decoder<br/>Media Foundation, Ogg"]
  end

  WAV[("Recording<br/>WAV on disk")]

  subgraph Engine["Engine process"]
    VAD[Voice activity detection]
    ASR[Streaming recognition]
    REF["Refinement<br/>with glossary"]
    SPK[Speaker tracking]
    TR[Translation control]
  end

  MT["lecturiend-translate (C++)<br/>llama.cpp"]

  subgraph Main["Main process"]
    SES[Session control and watchdogs]
    DB[("SQLite")]
  end

  UI["Main window and<br/>floating captions"]

  MIC --> REC
  SYS --> REC
  FILE --> DEC
  REC --> WAV
  DEC --> WAV
  WAV --> VAD --> ASR
  ASR -->|finished sentence| REF
  ASR -->|open sentence| TR
  REF --> TR
  TR <--> MT
  WAV --> SPK
  ASR --> SES
  TR --> SES
  SPK --> SES
  SES --> DB
  SES --> UI
```

The recorder writes audio to disk, and the engine follows that file. Unprocessed audio therefore waits on disk rather than in
memory, and a failure of one process does not affect the other. Files use the same helper but a separate batch path in the
engine. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the processes, the pipelines and the design decisions.

**Technology:** Electron, TypeScript, React, SQLite, C and C++, with [transcribe.cpp](https://www.npmjs.com/package/transcribe-cpp)
(speech), [llama.cpp](https://github.com/ggml-org/llama.cpp) (translation) and [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
(voice comparison). GPU inference uses Vulkan.

## Models

The models are developed by third parties and downloaded from Hugging Face on request. Each file is pinned to a commit and a
SHA-256 checksum. None of them is included in the installer.

| Model | Purpose | Runtime | License |
| --- | --- | --- | --- |
| Silero VAD 6.2 | Voice activity detection | transcribe.cpp | MIT |
| Nemotron 3.5 ASR Streaming 0.6B (NVIDIA) | Streaming recognition | transcribe.cpp | OpenMDW-1.1 |
| Cohere Transcribe 2.0 and 2.0 nano (Cohere Labs) | Refinement and file transcription | transcribe.cpp | Apache-2.0 |
| Qwen3-ASR 1.7B and 0.6B (Qwen) | Refinement for Chinese | transcribe.cpp | Apache-2.0 |
| Nemotron 3 Diarization (NVIDIA) | Speaker segmentation | transcribe.cpp | OpenMDW-1.1 |
| 3D-Speaker CAM++ (Alibaba) | Voice comparison | sherpa-onnx | Apache-2.0 |
| Hy-MT3 7B and 1.8B (Tencent) | Translation | llama.cpp | Apache-2.0 |

[docs/LICENSES.md](docs/LICENSES.md) lists the sources and the licenses of all bundled components.

## Performance

All values were measured on **one high-end laptop** (Core i9-13980HX, GeForce RTX 4080 Laptop with 12 GB, Windows 11, mains
power). They describe this computer and these recordings and do not predict results on other hardware or in other lecture halls.

**Live, English to Chinese.** First 60 s of a conference talk (ACL 60/60 development set), played in real time with speaker
tracking enabled. Such a short sample shows the behavior of the pipeline, not a general error rate.

| Tier | WER, live text | WER, final text | Word on screen, median | Final translation, median / 95th percentile | Additional power, CPU package + GPU |
| --- | --- | --- | --- | --- | --- |
| Balanced | 5.0 % | 1.4 % | 113 ms | 218 / 361 ms | 3.7 + 7.0 W |
| Light | 5.0 % | 1.4 % | 181 ms | 154 / 266 ms | 2.8 + 4.5 W |
| No graphics card | 4.3 % | 1.4 % | 411 ms | 614 / 1422 ms | 25.6 + 0 W |

**Files, English to Chinese, balanced tier.** Complete recordings of real conference talks with accented English.

| Recording | Duration | Processing time | WER | Additional energy per hour of audio |
| --- | --- | --- | --- | --- |
| Development set, used for tuning | 53 min | 55 s | 4.0 % | 2.1 Wh |
| Evaluation set, not used for tuning | 53 min | 54 to 66 s | 8.2 % | 2.0 to 2.4 Wh |

- **WER** is the word error rate against the reference transcript.
- **Final translation** is the time from the end of a sentence, as detected by the application, to its final translation.
- **Additional power and energy** are the CPU package and GPU consumption above idle, read from hardware counters. They exclude
  the display, memory and power supply and are not the consumption of the whole computer. Single readings are uncertain by 1 to 1.5 W.
- The third row used the processor of the same laptop. It is not a measurement of a low-end computer.

Difficult audio is recognized less accurately. A distant microphone roughly doubled the error rate, and live Chinese meetings on
the processor had 7 to 17 % incorrect characters. Methods, further results and corrections are documented in
[docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Requirements

- Windows 11, 64-bit. Windows 10 has not been tested.
- 16 GB of memory recommended. With less free memory, translation is deferred until recognition has finished.
- Optional: an NVIDIA graphics card with at least 4 GB of memory and a driver with Vulkan support.
- 3 to 10 GB of disk space for models, and about 110 MB per hour of recording.

The application selects a tier automatically from the graphics card and the memory that is currently free.

| Tier | Free video memory | Download, English lectures | Download, Chinese lectures |
| --- | --- | --- | --- |
| High quality | about 10 GB, selected automatically from 16 GB cards | 7.7 GB | 9.9 GB |
| Balanced | about 6 GB | 4.5 GB | 6.6 GB |
| Light | about 4 GB | 2.6 GB | 3.5 GB |
| No graphics card | none; 16 GB of main memory recommended | 2.6 GB | 3.5 GB |

Development and testing took place on Intel processors and NVIDIA graphics. Integrated graphics are not used for inference, and
AMD hardware has not been tested.

## Installation

The release candidate is not publicly available. Anyone with access to the repository can
[build the installer](#building-from-source). After publication, installers will appear under
[Releases](https://github.com/Sylvan24/Lecturiend/releases).

1. Compare the SHA-256 checksum of the installer with the value in the [release notes](docs/releases/0.2.0-rc.1.md):

   ```powershell
   Get-FileHash .\Lecturiend-Setup-0.2.0-rc.1.exe
   ```

2. Run the installer. Administrator rights are not required. The installer is not code-signed, so Windows SmartScreen may display a
   warning. There is no need to disable any security feature.
3. Select the language of your lectures and download the models. Interrupted downloads can be resumed.

Uninstalling the application does not delete recordings, transcripts or models.

## Quick start

**Lecture in the room.** Select *Microphone*, choose the languages and start listening. Place the microphone close to the
speaker. Obtain permission before recording a lecture.

**Online lecture.** Select *Computer audio* and play the lecture, meeting or video.

**Audio and video files.** Open *History*, then select *Transcribe files* or drop the files onto the page.

**Floating captions.** Select *Open floating captions* during a lecture. Appearance and click-through are configured in *Settings*.

**Afterwards.** Open the session in *History* to search, play back or edit it. *Transcribe again in depth* produces a more accurate
transcript and keeps your edits. *Export* writes subtitles, documents or data files.

The [user guide](docs/USER_GUIDE.md) covers glossaries, speakers, data storage, backups and troubleshooting.

## Building from source

Requirements: Windows 11 x64, Node.js 22.12 or later, Git, CMake, Ninja and GCC (MinGW-w64).

```powershell
git clone https://github.com/Sylvan24/Lecturiend.git
cd Lecturiend
npm ci
npm run setup
npm run dev
```

`npm run setup` downloads the pinned llama.cpp release and compiles the native components. `npm test` runs the unit tests, and
`npm run dist` creates the installer in `release/`. See [docs/BUILD.md](docs/BUILD.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Privacy

- Recognition, translation, speaker tracking and term extraction run on the local computer. The application contains no
  telemetry and does not upload recordings, transcripts, documents or voice samples.
- Network access is limited to model downloads and to *Check for updates*, both of which are started by the user.
- Recordings, transcripts, glossaries, voice samples and models are stored in a data folder that the user selects.
- Voices are enrolled only on explicit request. Deleting a voice also removes its samples from the database files and backups.
- The local log contains technical messages but no captions, titles or file names.

Data is stored unencrypted. Anyone with access to the Windows account can read it; use BitLocker or a similar mechanism if you
need encryption. Security issues are handled according to [SECURITY.md](SECURITY.md).

## Limitations

- Only English and Simplified Chinese are supported.
- Overlapping speech is marked but not separated. People who speak very little may not receive a speaker label.
- Without a graphics card, the final text and translation of long Chinese sentences may take 2 to 5 s.
- Real microphones over a complete lecture, USB and Bluetooth device changes, and laptops without a graphics card have not been
  verified. See the [release checklist](docs/RELEASE_CHECKLIST.md) for the exact status.
- Recovery mechanisms reduce the risk of data loss but cannot exclude it. Keep a separate copy of important recordings.

## Documentation

| For users | For developers |
| --- | --- |
| [User guide](docs/USER_GUIDE.md) | [Architecture](docs/ARCHITECTURE.md) |
| [Changelog](CHANGELOG.md) | [Building and releasing](docs/BUILD.md) |
| [Release notes](docs/releases/0.2.0-rc.1.md) | [Benchmarks](docs/BENCHMARKS.md) and [research log](docs/RESEARCH.md) |
| [Licenses](docs/LICENSES.md) | [Contributing](CONTRIBUTING.md) |
| [Security policy](SECURITY.md) | [Project status](docs/STATUS.md) and [resolved defects](docs/DEFECTS.md) |

## License

The source code is available under the [MIT License](LICENSE). Models and third-party components are subject to
[their own licenses](docs/LICENSES.md).

## Acknowledgements

Lecturiend builds on [transcribe.cpp](https://www.npmjs.com/package/transcribe-cpp),
[llama.cpp](https://github.com/ggml-org/llama.cpp), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx),
[miniaudio](https://github.com/mackron/miniaudio), [PDF.js](https://github.com/mozilla/pdf.js),
[Electron](https://www.electronjs.org) and the authors of the models listed above. Measurements use the ACL 60/60, AMI, FLEURS and
AISHELL-4 data sets, which are not part of this repository.

Developed with the assistance of Claude Opus 5.6.
