# Licences

Lecturiend itself: [MIT](../LICENSE), Copyright (c) 2026 Sylvan24.

## In the installer

Full texts are in `resources/licenses/THIRD_PARTY_NOTICES.txt` of the installed app (Settings, About, Third-party licences), those of
Chromium in `LICENSES.chromium.html` beside the program. `scripts/collect-redist.mjs` writes the file, `scripts/release-info.mjs`
the list of all parts with versions (`release/Lecturiend-<version>.cdx.json`, CycloneDX 1.6).

| Part | Licence |
| --- | --- |
| Electron, with Chromium and Node.js | MIT, and those in `LICENSES.chromium.html` |
| React, scheduler, fflate, koffi, transcribe-cpp (changed by `native/transcribe.patch`), ggml, miniz | MIT |
| lucide-react | ISC |
| PDF.js | Apache-2.0 |
| Character maps in PDF.js | BSD-3-Clause (Adobe) |
| sherpa-onnx | Apache-2.0 |
| ONNX Runtime, in sherpa-onnx | MIT |
| llama.cpp | MIT |
| In llama.cpp: BoringSSL; cpp-httplib, JSON for Modern C++, rotate-bits; Wuffs; xxHash; subprocess.h, SHA-1, SHA-256 | Apache-2.0; MIT; Apache-2.0 or MIT; BSD-2-Clause; public domain |
| LLVM OpenMP runtime | Apache-2.0 with LLVM exception |
| miniaudio, stb_vorbis | Public domain, or MIT-0 and MIT |
| GCC runtime, linked into three programs | GPL-3.0 with GCC Runtime Library Exception: no conditions on the app |
| Microsoft Visual C++ Runtime | Redistributable under the terms of Visual Studio |

None of these asks for the source of Lecturiend or limits what it is used for.

## Models

**Not in the installer.** The app downloads them from Hugging Face when the user asks for it, each from a fixed commit and with a fixed
SHA-256 (`src/shared/catalog.ts`). Licences as given by the repositories, looked up on 2026-12-24:

| Model | Files from | Original by | Licence |
| --- | --- | --- | --- |
| Silero VAD 6.2 | handy-computer | Silero | MIT |
| Nemotron 3.5 ASR Streaming 0.6B | handy-computer | NVIDIA | OpenMDW-1.1 |
| Nemotron 3 Diarization | handy-computer | NVIDIA | OpenMDW-1.1 |
| Cohere Transcribe 2.0 and nano | handy-computer | Cohere Labs | Apache-2.0 |
| Qwen3-ASR 1.7B and 0.6B | handy-computer | Qwen | Apache-2.0 |
| Hy-MT3 7B and 1.8B | tencent | Tencent | Apache-2.0 |
| 3D-Speaker CAM++ | csukuangfj | 3D-Speaker (Alibaba) | Apache-2.0, see below |

- The repository with the CAM++ file names no licence. Apache-2.0 is that of the 3D-Speaker project. Whoever wants to hand out the
  file with the app should ask first. Downloading it for use is what sherpa-onnx documents.
- Bundling any model would mean passing on its licence and notice files as well. This is one reason why none is bundled.

## Test material

ACL 60/60, AMI, FLEURS (CC BY 4.0) and AISHELL-4 (Apache-2.0) were used for measurements. None of it is in the repository or the installer.
