# Engine updates

The engine is the part of Lecturiend that runs the models. It has its own version and can be updated without a new version of the application.
Maintainers find the release steps in Chinese in [ENGINE_RELEASE.zh-CN.md](ENGINE_RELEASE.zh-CN.md).

## Contents of the engine

| Component | Updated with the engine | Reason |
| --- | --- | --- |
| Translation: `lecturiend-translate`, `llama-server`, llama.cpp, ggml, OpenMP and Visual C++ runtime | Yes | Separate programs with a defined protocol |
| Speech: `transcribe.dll` with its ggml libraries (processor and Vulkan) | Yes | Loaded from an explicit path; its C interface is identified by a hash |
| Recognition and translation control (`src/engine`), binding of the speech library | No | JavaScript in the integrity-protected archive of the application |
| sherpa-onnx with ONNX Runtime (voice comparison) | No | Node.js addon that is bound to the binary interface of Electron |
| `lecturiend-helper` (audio capture, decoding) | No | Recording must not depend on an updated component |
| CUDA libraries for NVIDIA cards | No | Optional download that only some computers can use; see below |
| Models | No | Already managed separately, each with its own checksum |

To include another component, it must be a program or library with a stable interface that is loaded from an explicit path. Add it to `build()` in
`scripts/engine.mjs`, to `REQUIRED` in `src/main/manifest.ts` and to `Runtime` in `src/main/engines.ts`, and test it in `testEngine`
(`src/main/engine-setup.ts`). Increment the interface version.

## Versions

`engine.json` is the source of the engine version. `lecturiend-translate --version` reports the version it was compiled with, so a changed manifest alone
is not accepted as an update.

`engineApiVersion` describes the interface to the application (`ENGINE_API` in `src/shared/engine.ts`): the protocol of `lecturiend-translate`, the
arguments and endpoints of `llama-server` and the folder layout. Increment it for every incompatible change. The application only accepts its own
interface version, and a speech library whose interface hash matches its binding.

| Change | Required release |
| --- | --- |
| New llama.cpp or ggml build, corrected native code, same interface | Engine |
| New interface version, new binding of the speech library | Application, then engine |
| Changes in `src/` | Application |

## Storage and selection

The bundled engine stays inside the installation and is never modified. Updates are stored in `%LOCALAPPDATA%\Lecturiend\engines`:

| Path | Contents |
| --- | --- |
| `<version>\` | One complete engine with its signed manifest |
| `staging\` | Download in progress; removed at every start |
| `active.json` | Active, previous and pending version, and versions that failed |

At startup, the application uses the first engine that passes all checks: the pending one, the active one, the previous one, the bundled one. The checks
cover signature, compatibility and the SHA-256 checksum of every file. If the bundled engine is as new as the downloaded one, the bundled one is used.

## Update procedure in the application

1. The user selects *Check for updates*, or has enabled the check for updates at startup. All pages of the release list are read; only tags beginning with `engine-v` are considered. Final versions of the application are offered only final engines. The newest compatible version is offered; versions that require another application, and releases that are incomplete or not correctly signed, are skipped.
2. The manifest is accepted only with a valid Ed25519 signature of a key in `engine-keys.json` and if its version equals the tag.
3. The package is downloaded to `staging`. Size and checksum must match. Only files listed in the manifest are extracted, each with a verified size and checksum.
4. The programs and the speech library are started once. The folder is then renamed to its version and marked as pending.
5. After a restart, the engine is tested with the installed models. It becomes active only if this succeeds.
6. Two interrupted activations, a failed test, damaged files or repeated crashes before the first completed session lead back to the previous engine. The user is informed, and the reason is written to the log.

A running session is never interrupted. Without a network connection, only the check fails.

## CUDA component

Every engine supports graphics cards through Vulkan. For NVIDIA cards, an optional component adds two libraries (`llama/ggml-cuda.dll` and
`speech/ggml-cuda.dll`), because speech recognition and translation use different versions of ggml. It is offered in the settings only on computers with such a card
and is never downloaded without a decision of the user. Neither the CUDA Toolkit nor cuBLAS is required.

| Property | Rule |
| --- | --- |
| Release | Additional files of the engine release: `cuda-manifest.json`, `cuda-manifest.sig` and the archive |
| Signature | Same key as the engine, with a different prefix (`lecturiend-cuda-v1`), so that neither manifest is accepted as the other |
| Compatibility | `requires` contains the checksums of the two `ggml-base.dll` files for which it was compiled. An engine with other files does not use it, and later engines with the same files do |
| Requirements | Driver for CUDA 13.0 (580 or later) and compute capability 7.5 or later, as in GeForce RTX 20, 30, 40 and 50. Checked before the download. Only an RTX 4080 Laptop GPU was available for tests |
| Storage | `%LOCALAPPDATA%\Lecturiend\cuda\<version>`. The folders of the engines are not modified |
| Test | Both libraries compute once with the installed models before the component is used |

If the component fails, the session continues with Vulkan and then on the processor. After failures in two consecutive runs it remains off until the driver or the
component changes or the user selects *Retry*. Removing it restores the previous state completely.

`npm run cuda:build` compiles both libraries from the pinned sources of the engine and the patches in `native/cuda`. It requires Visual Studio with C++, CMake and Ninja, downloads
the compiler from NVIDIA with fixed checksums, and takes one to two hours. `CUDA_ARCHITECTURES=86-real` compiles for a single generation during development; such a package is not
for publication. `npm run cuda:package` and `npm run cuda:verify` correspond to the commands of the engine and need its folder in `release/engine`.

If `ggml-base.dll` of an engine changes, a new component is required. The engine workflow builds it with every engine release.

## Signing

`engine-keys.json` contains the trusted public keys (Ed25519, SPKI, Base64). An application without a key does not download any engine. There is no way to
disable the verification at run time. `engine:package` refuses a private key whose public key is not in this file.

The private key belongs only into the secret `LECTURIEND_ENGINE_KEY` of the protected GitHub environment `engine-release` and an offline backup. Never add it to
the repository, a build or an issue. To replace a key, publish an application version that trusts both keys, sign later engines with the new one, and remove
the old key in a later version. If a key is disclosed, remove it and publish a new application version immediately.

## Building and testing

```powershell
npm run engine:build
npm run engine:package
npm run engine:verify
npm run engine:smoke
```

`engine:build` assembles `release/engine/<version>` and verifies that every imported library is present. `engine:package` creates the archive, the manifest, the checksums and, if
`LECTURIEND_ENGINE_KEY_FILE` names a private key, the signature. `engine:verify` and `engine:smoke` use the verification code of the application.

For a complete test with a local server, create a test key with `node scripts/engine.mjs keygen .dev/testkey` and a JSON file with `key` (public key), `releases` and
`assets` (addresses on 127.0.0.1). Build with `LECTURIEND_ENGINE_TEST` set to the path of this file. `npm run dist` rejects such builds.
