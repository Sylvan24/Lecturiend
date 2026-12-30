# Building and releasing

## Prerequisites

Windows 11 x64, Node.js 22.18 or later, Git, CMake, Ninja and GCC (MinGW-w64).

Without a C++ toolchain the application can still be developed, with two restrictions: the published speech library is used, so glossary terms are only
corrected after recognition, and live translation runs on `llama-server`, which consumes more energy. The audio helper always requires GCC or the
Visual Studio compiler.

## Setup

```powershell
npm ci
npm run setup
npm run dev
```

`npm run setup` performs the following steps:

| Script | Purpose |
| --- | --- |
| `fetch-runtime.mjs` | Downloads the pinned llama.cpp release and verifies its checksum |
| `build-translator.mjs` | Compiles `lecturiend-translate.exe` |
| `build-helper.mjs` | Compiles `lecturiend-helper.exe` |
| `build-recognizer.mjs` | Builds transcribe.cpp with `native/transcribe.patch` |
| `build-cpu.mjs` | Builds the processor libraries for AVX2 and AVX-VNNI with the kernels in `native/ggml`, and tests them |
| `collect-redist.mjs` | Collects the Visual C++ runtime and third-party license texts |

Repeat the setup after every `npm ci`, which restores the published speech libraries.

`build-cpu.mjs` downloads its compiler (llvm-mingw, 190 MB, pinned by checksum) to `.dev/bin` once. Files named `KERNELS` contain checksums of the inputs and the results, so a changed source,
patch or library leads to a new build. The test compares every kernel with the implementation of ggml or with double precision. Libraries whose instructions the build computer lacks are
reported as not tested. `node scripts/build-cpu.mjs check` repeats only the test.

## Verification

```powershell
npm run typecheck
npm test
```

## Installer

```powershell
npm run dist
node scripts/smoke.mjs
```

`release/` then contains the installer, `SHA256SUMS.txt` and a CycloneDX bill of materials. Nothing is uploaded. `smoke.mjs` starts the packaged
application and verifies the native libraries.

Builds are repeatable but not bit-identical. All dependencies are pinned (`package-lock.json`, `fetch-runtime.mjs`, `build-recognizer.mjs`, `build-cpu.mjs`,
`catalog.ts`), but the compilers are those of the build computer, and the installer contains timestamps.

### Testing next to an installed version

The regular installer replaces an existing installation. Use a separate identity for tests:

```powershell
npx electron-builder --win nsis --publish never -c.appId=io.github.sylvan24.lecturiend.selftest "-c.productName=Lecturiend Selftest" -c.directories.output=.dev/selftest
```

**Always** start the application with `LECTURIEND_USER_DATA` set to a separate folder. The test identity separates only the installation; without the variable, the application uses the real profile and data.
Builds with `LECTURIEND_ENGINE_TEST` refuse to start without it.

## Environment variables

| Variable | Effect |
| --- | --- |
| `LECTURIEND_USER_DATA` | Uses a separate profile and never accesses the default data folders |
| `LECTURIEND_TEST_AUDIO` | Reads a WAV file instead of an audio device; development builds only |
| `LECTURIEND_ENGINE_TEST` | Build variable for tests of engine updates, see [ENGINE.md](ENGINE.md) |
| `TRANSCRIBE_LIBRARY` | Loads a different speech library, which must be located next to its ggml libraries |

## Benchmarks

```powershell
npx electron-vite build
node bench/run.mjs --wav audio.wav --tier balanced --seconds 60 --out result.json
python bench/score.py result.json reference.json
python bench/quality.py result.json reference.json --show
python bench/stability.py result.json
```

`quality.py` lists errors by kind: omitted and invented speech, sentence beginnings and ends, numbers, terms and other scripts. `stability.py` measures how much displayed text is replaced and how long a word
remains uncertain. `bench/run.mjs translate` checks the meaning of translations with `bench/lectures.json` and
`bench/lectures-held-out.json`, and `bench/run.mjs replay` repeats a recorded session through the translation layer without audio and compares every final translation with an independent one.
`bench/sets.json` names the recordings. Settings are chosen on the development sets only.

`--batch` processes the file like an import, and `--energy` records energy counters. Each script documents its options. Audio files and models are not part of
the repository. Results are only comparable if no other program uses the GPU or processor.

## Release procedure

1. Update the version in `package.json` with `npm version --no-git-tag-version`. The application, the installer and the bill of materials read it from
   there. Update the version references in both README files, `CHANGELOG.md` and `docs/releases/<version>.md`.
2. Check the affected functions in the application, and update the known limitations in the release notes.
3. Commit, wait for CI, build the installer and verify it with `scripts/smoke.mjs`.
4. If the native components have changed since the last engine release, increase `engineVersion` in `engine.json` before the build.
5. Describe the version in `app-release.json`: release notes in both languages, which the application displays, and the oldest version that may be updated directly.
6. Sign the update: set `LECTURIEND_ENGINE_KEY_FILE` to the private key during `npm run dist`, which then also creates `app-manifest.json` and `app-manifest.sig`. Without a key, the release can only be installed manually.
7. After approval by the project owner: create the tag `v<version>` and publish the release with the installer built and tested in step 3, its checksums, its bill of materials and both manifest files.

The update check reads the list of GitHub releases without credentials. Final versions are offered only final versions, pre-releases are also offered newer
pre-releases. A release with a signed manifest is downloaded and installed from within the application; for any other release, the page is opened in the browser. Tags beginning with `engine-v` belong to the engine, which has a
separate release procedure ([ENGINE.md](ENGINE.md)). Never mark an engine release as the latest release.

**Code signing.** The installer is distributed without a code signature. Users verify it with the published SHA-256 checksum.
