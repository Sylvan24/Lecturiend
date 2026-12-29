# Licenses

Lecturiend itself: [MIT](../LICENSE), Copyright (c) 2026 Sylvan24.

## In the installer

Full texts are in `resources/licenses/THIRD_PARTY_NOTICES.txt` of the installed app (Settings, About, Third-party licenses), those of
Chromium in `LICENSES.chromium.html` beside the program. `scripts/collect-redist.mjs` writes the file, `scripts/release-info.mjs`
the list of all parts with versions (`release/Lecturiend-<version>.cdx.json`, CycloneDX 1.6).

| Part | License |
| --- | --- |
| Electron, with Chromium and Node.js | MIT, and those in `LICENSES.chromium.html` |
| React, scheduler, fflate, koffi, transcribe-cpp (modified by `native/transcribe.patch`), ggml, miniz | MIT |
| lucide-react | ISC |
| PDF.js | Apache-2.0 |
| Character maps in PDF.js | BSD-3-Clause (Adobe) |
| sherpa-onnx | Apache-2.0 |
| ONNX Runtime, in sherpa-onnx | MIT |
| llama.cpp (processor libraries modified by `native/ggml`) | MIT |
| In llama.cpp: BoringSSL; cpp-httplib, JSON for Modern C++, rotate-bits; Wuffs; xxHash; subprocess.h, SHA-1, SHA-256 | Apache-2.0; MIT; Apache-2.0 or MIT; BSD-2-Clause; public domain |
| LLVM OpenMP runtime | Apache-2.0 with LLVM exception |
| LLVM and MinGW-w64 runtimes, linked into two processor libraries each | Apache-2.0 with LLVM exception; MinGW-w64 runtime license |
| miniaudio, stb_vorbis | Public domain, or MIT-0 and MIT |
| GCC runtime, linked into three programs | GPL-3.0 with GCC Runtime Library Exception, which imposes no conditions on the application |
| Microsoft Visual C++ Runtime | Redistributable under the terms of Visual Studio |

The optional CUDA component is not part of the installer. Its archive contains its own notices:

| Part | License |
| --- | --- |
| ggml with its CUDA backend (modified by `native/cuda`) | MIT |
| CUB, in some kernels | BSD-3-Clause |
| CUDA runtime, linked statically | Redistributable as part of an application under the EULA of the CUDA Toolkit (attachment A) |

None of these licenses requires disclosure of the Lecturiend source code or restricts its use.

## Models

Models are not part of the installer. The application downloads them from Hugging Face on request, each pinned to a commit and a SHA-256 checksum
(`src/shared/catalog.ts`). Licenses as stated by the source repositories on 2026-12-24:

| Model | Files from | Original by | License |
| --- | --- | --- | --- |
| Silero VAD 6.2 | handy-computer | Silero | MIT |
| Nemotron 3.5 ASR Streaming 0.6B | handy-computer | NVIDIA | OpenMDW-1.1 |
| Nemotron 3 Diarization | handy-computer | NVIDIA | OpenMDW-1.1 |
| Cohere Transcribe 2.0 and nano | handy-computer | Cohere Labs | Apache-2.0 |
| Qwen3-ASR 1.7B and 0.6B | handy-computer | Qwen | Apache-2.0 |
| Hy-MT3 7B and 1.8B | tencent | Tencent | Apache-2.0 |
| 3D-Speaker CAM++ | csukuangfj | 3D-Speaker (Alibaba) | Apache-2.0, see below |

- The repository that provides the CAM++ file does not state a license. Apache-2.0 is the license of the 3D-Speaker project. Clarify the terms before redistributing the
  file with the application. Downloading it for use is the procedure documented by sherpa-onnx.
- Models are not bundled. Bundling would require redistributing their license and notice files.

## Term lists

Term lists are not part of the installer. The application downloads them from their publishers on request (`src/shared/packs.ts`) and displays the source beside each list.

| Subjects | Publisher | License |
| --- | --- | --- |
| Artificial intelligence | [Synced (机器之心) terminology database](https://github.com/jiqizhixin/Artificial-Intelligence-Terminology-Database), fixed commit | CC BY-NC-SA 4.0: attribution, no commercial use |
| 17 subjects from mathematics to music | [National Academy for Educational Research](https://terms.naer.edu.tw), Taiwan, through [data.gov.tw](https://data.gov.tw) | Open Government Data License, version 1.0: attribution |
| Medicine, law, economics | [ECDICT](https://github.com/skywind3000/ECDICT), fixed commit | MIT |

`src/shared/common-words.ts`, a list of 3129 frequent English words that is part of the application, was derived from the frequency ranks in ECDICT (MIT, Copyright (c) 2025 Linwei).

## Test material

ACL 60/60, AMI, FLEURS (CC BY 4.0) and AISHELL-4 (Apache-2.0) were used for measurements. They are included neither in the repository nor in the installer.
