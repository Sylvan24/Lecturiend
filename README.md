<div align="center">

<img src="build/icon.svg" width="96" alt="Lecturiend logo">

# Lecturiend

**Understand every lecture.**<br>
Real-time captions and translation, entirely on your device.

**English** | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Platform: Windows 11 x64](https://img.shields.io/badge/platform-Windows%2011%20x64-0078d4)
![Version: 0.6.0](https://img.shields.io/badge/version-0.6.0-blue)

<img src="docs/images/live-en.webp" width="860" alt="Live bilingual captions with speaker labels in the dark theme">

</div>

**Follow a lecture in another language while it is being given.** Lecturiend turns speech into bilingual captions on your own
computer: no cloud, no account, no subscription, no time limit.

<div align="center">

| 0.1 s | 0.2 s | 55 s | 0 |
| :---: | :---: | :---: | :---: |
| until a spoken word appears | from the end of a sentence to its final translation | to transcribe and translate 53 minutes of recordings | minutes of quota, bytes of audio uploaded |

<sub>Measured on one high-end laptop (RTX 4080 Laptop GPU), English to Chinese; the first two values are medians. [Conditions and other hardware](#performance)</sub>

</div>

> [!NOTE]
> English and Simplified Chinese are supported, in both directions.

**Contents:** [Why Lecturiend](#why-lecturiend) | [Features](#features) | [Technical highlights](#technical-highlights) | [Architecture](#architecture) |
[Models](#models) | [Performance](#performance) | [Requirements](#requirements) | [Installation](#installation) |
[Quick start](#quick-start) | [Building from source](#building-from-source) | [Privacy](#privacy) |
[Limitations](#limitations) | [Documentation](#documentation)

## Why Lecturiend

Built for one job: understanding a 90-minute lecture in English or Chinese.

| | **Lecturiend** | Windows Live Captions | Buzz | Otter Basic |
| --- | --- | --- | --- | --- |
| Cost and limits | **Free, unlimited** | Included in Windows | Free, unlimited | 300 min per month, 30 min per conversation |
| Audio stays on your computer | **Yes** | Yes | Yes | No, cloud service |
| Live translation, English to Chinese | **Built in, offline** | Copilot+ PC required | Separate AI service or local model server required | Not listed |
| Hardware for live translation | **NVIDIA card with 4 GB, or processor only** | Copilot+ PC | Depends on the chosen service | Any, online |
| Sound of the computer | **One click** | Yes | Virtual audio cable required | Not listed; joins online meetings |
| Who is speaking | **Live, remembers enrolled voices** | Not documented | For files | Yes |
| Terms from your own slides | **Extracted from PDF, Word and PowerPoint** | Not documented | Typed by hand as a prompt | Paid plans: team vocabulary |
| Subject term lists | **21 subjects, one click** | Not documented | Not documented | Not listed |
| Transcript and recording afterwards | **Search, playback, editing, 7 export formats** | Captions are not stored | Search, playback, editing, several formats | Playback, export as TXT and MP3 |

<sub>Sources, checked on 25 December 2026:
[Microsoft Support](https://support.microsoft.com/en-us/accessibility/windows/use-live-captions-to-better-understand-audio),
[Buzz](https://github.com/chidiwilliams/buzz) [documentation](https://chidiwilliams.github.io/buzz/),
[Otter pricing](https://otter.ai/pricing). "Not documented" and "not listed" mean that these pages do not mention the function. The products were not
benchmarked against each other.</sub>

**Choose another product if** you need more than two languages (Live Captions translates over 40 into English and 27 into Chinese, Buzz recognizes those of Whisper), macOS or
Linux (Buzz), or shared notes for a team (Otter).

## Features

| | |
| --- | --- |
| **Live recognition** | Text appears word by word while the speaker is talking. When a sentence ends, a more accurate model transcribes it again and the final text replaces the draft once. |
| **Live translation** | Unfinished sentences are translated continuously. Confirmed parts stay in place, and the uncertain end is dimmed. |
| **Audio capture** | Microphone for lectures in the room, system audio for online lectures, meetings and videos. |
| **File transcription** | MP3, M4A, FLAC, WMA, WAV, Ogg, Opus, MP4, MKV, WebM, MOV and AVI, individually or in a queue. Jobs can be paused and continue after a restart. Source files are never modified. |
| **Speakers** | Automatic speaker labels, names and roles, a timeline, and optional recognition of enrolled voices in later lectures. |
| **Terminology** | Term lists for 21 subjects, downloaded from their publishers with one click; six short built-in lists; CSV and TXT import; term extraction from PDF, Word and PowerPoint files. |
| **Floating captions** | An always-on-top caption window with adjustable size, color, opacity and number of lines, and optional click-through. |
| **History** | Full-text search, editing, synchronized playback, and a second, more accurate transcription that preserves manual edits. |
| **Export** | SRT, WebVTT, Word, plain text, Markdown, CSV and JSON. |
| **Power display** | Measured power of the processor and the graphics card, and an estimate of what Lecturiend adds. |
| **Hardware in use** | Every model is listed with the device, instruction set and number of threads it is actually using. Threads are assigned according to the detected processor. |
| **Updates** | New versions are downloaded, verified with a signature and installed after confirmation. The engine that runs the models can be updated separately, is tested before use and can be reverted. |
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

| | What you notice | What makes it possible |
| --- | --- | --- |
| **Two models listen** | Words appear after **0.1 s**, and the finished sentence is corrected once: word error rate **5.0 % → 1.4 %** in the test clip | A streaming model writes, an accurate offline model decodes every finished sentence again, and corrections are accepted only with sufficient evidence |
| **Translation while the lecturer speaks** | The translation grows with the sentence and is final **0.2 s** after it ends. The final version depends only on the final text | Own C++ backend on llama.cpp: the previous translation becomes the draft, and the model verifies up to 24 tokens per step. **53 % fewer decoding steps** |
| **Terms are proven, not guessed** | Correct glossary terms in unseen lectures: **57.9 % → 77.4 %** | Every candidate is decoded with and without the term against the same audio. The term is written only if the audio supports it |
| **Works without a graphics card** | Live captions and translation on the processor alone, tested on a high-end processor with the graphics card unused | Incremental translation and silence detection lowered the additional processor power **from 35 to 24 W** |
| **CUDA without the baggage** | Optional **82 MB** download for NVIDIA cards, no CUDA Toolkit. If it fails, the lecture continues with Vulkan | Own matrix kernels replace the large cuBLAS library, unused kernels are omitted, and the runtime is linked statically |
| **An hour in about a minute** | **53 min** of recordings transcribed and translated in **55 s** | Batched decoding, overlapping segments joined at shared words, parallel translation contexts |
| **It knows the voices** | "Teacher" remains "Teacher" after a break, a restart and in the next lecture | Voice samples precede every block of audio, and a second model must agree before a name is shown |
| **A crash does not end the recording** | Captions continued **5.5 s** after the recognition process had been terminated, and the recording was complete | Recording runs in its own process. The audio file on disk is the only connection to recognition |
| **Your corrections are safe** | A second, more accurate transcription keeps what you have edited | Results are merged only when complete, and edited sections are preserved |

Lecturiend does not train its own models; it combines [published models](#models) with its own native components. The
[architecture](docs/ARCHITECTURE.md) explains the mechanisms, and the [benchmarks](docs/BENCHMARKS.md) state the conditions of every value.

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

  subgraph Bundle["Engine bundle, updated separately"]
    MT["lecturiend-translate (C++)<br/>llama.cpp"]
    SL["Speech library<br/>transcribe.cpp"]
  end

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
  ASR <--> SL
  REF <--> SL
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
(voice comparison). GPU inference uses Vulkan or, with an optional component for NVIDIA cards, CUDA.

## Models

The models are developed by third parties and downloaded from Hugging Face on request. Each file is pinned to a commit and a
SHA-256 checksum. None of them is included in the installer.

| Model | Purpose | Runtime |
| --- | --- | --- |
| Silero VAD 6.2 | Voice activity detection | transcribe.cpp |
| Nemotron 3.5 ASR Streaming 0.6B (NVIDIA) | Streaming recognition | transcribe.cpp |
| Cohere Transcribe 2.0 and 2.0 nano (Cohere Labs) | Refinement and file transcription | transcribe.cpp |
| Qwen3-ASR 1.7B and 0.6B (Qwen) | Refinement for Chinese | transcribe.cpp |
| Nemotron 3 Diarization (NVIDIA) | Speaker segmentation | transcribe.cpp |
| 3D-Speaker CAM++ (Alibaba) | Voice comparison | sherpa-onnx |
| Hy-MT3 7B and 1.8B (Tencent) | Translation | llama.cpp |

[docs/LICENSES.md](docs/LICENSES.md) lists the sources and licenses of all models, term lists and bundled components.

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
- **CUDA:** these tables were measured with Vulkan. With the optional component, the speech models on their own need 22 to 33 % less time on the same card,
  and live sessions 8.9 instead of 10.1 Wh per hour of audio. The waiting time for a final translation hardly changes, because it depends mostly on recognizing the end of a sentence.

- **Mixed speech:** version 0.5.0 lowered the share of incorrect words in two recordings that switch between Chinese and English from about 18 to 13 % and from 17 to 27 % (several runs) to about 9 %. Recordings in one language changed by at most half a percentage point.
- **Steadier captions:** in 13 held-out recordings, version 0.6.0 erased 0.29 characters per character shown while a sentence was spoken, instead of 0.38. The mean error rate did not change (14.5 and 14.4 %). Without a graphics card, captions are not steadier than before.

Difficult audio is recognized less accurately. A distant microphone roughly doubled the error rate, and live Chinese meetings on
the processor had 7 to 17 % incorrect characters. Methods and further results are documented in
[docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Requirements

- Windows 11, 64-bit. Windows 10 has not been tested.
- 16 GB of memory recommended. With less free memory, translation is deferred until recognition has finished.
- Optional: an NVIDIA graphics card with at least 4 GB of memory and a driver with Vulkan support. The optional CUDA component
  requires a GeForce RTX 20 or later and driver 580 or later.
- 3 to 10 GB of disk space for models, and about 110 MB per hour of recording.

The application selects a tier automatically from the graphics card and the memory that is currently free.

| Tier | Free video memory | Download, English lectures | Download, Chinese lectures |
| --- | --- | --- | --- |
| High quality | about 10 GB, selected automatically from 16 GB cards | 7.7 GB | 9.9 GB |
| Balanced | about 5.6 GB; 6.4 GB for files | 4.5 GB | 6.6 GB |
| Light | about 3.3 GB | 2.6 GB | 3.5 GB |
| No graphics card | none; 16 GB of main memory recommended | 2.6 GB | 3.5 GB |

Development and testing took place on Intel processors and NVIDIA graphics. Integrated graphics are not used for inference, and
AMD hardware has not been tested.

## Installation

1. Download `Lecturiend-Setup-0.6.0.exe` from [Releases](https://github.com/Sylvan24/Lecturiend/releases/tag/v0.6.0).
2. Compare the SHA-256 checksum of the installer with the value in the [release notes](docs/releases/0.6.0.md):

   ```powershell
   Get-FileHash .\Lecturiend-Setup-0.6.0.exe
   ```

3. Run the installer. Administrator rights are not required. The installer is not code-signed, so Windows SmartScreen may display a
   warning. There is no need to disable any security feature.
4. Select the language of your lectures and download the models. Interrupted downloads can be resumed.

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

Requirements: Windows 11 x64, Node.js 22.18 or later, Git, CMake, Ninja and GCC (MinGW-w64).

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
- Network access is limited to downloads of models, term lists and updates and to *Check for updates*, all of which are started by the user. Checks at startup and automatic
  downloads of updates can be enabled in the settings and are off by default.
- Recordings, transcripts, glossaries, voice samples and models are stored in a data folder that the user selects.
- Voices are enrolled only on explicit request. Deleting a voice also removes its samples from the database files and backups.
- The local log contains technical messages but no captions, titles or file names.

Data is stored unencrypted. Anyone with access to the Windows account can read it; use BitLocker or a similar mechanism if you
need encryption.

## Limitations

- Only English and Simplified Chinese are supported.
- Overlapping speech is marked but not separated. People who speak very little may not receive a speaker label.
- Without a graphics card, the final text and translation of long Chinese sentences may take 2 to 5 s.
- Real microphones over a complete lecture, USB and Bluetooth device changes, and laptops without a graphics card have not been
  verified.
- Recovery mechanisms reduce the risk of data loss but cannot exclude it. Keep a separate copy of important recordings.

## Documentation

| For users | For developers |
| --- | --- |
| [User guide](docs/USER_GUIDE.md) | [Architecture](docs/ARCHITECTURE.md) |
| [Changelog](CHANGELOG.md) | [Building and releasing](docs/BUILD.md) |
| [Release notes](docs/releases/0.6.0.md) | [Benchmarks](docs/BENCHMARKS.md) |
| [Licenses](docs/LICENSES.md) | [Engine updates](docs/ENGINE.md) |
| | [Contributing](CONTRIBUTING.md) |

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
