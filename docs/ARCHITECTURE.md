# Architecture

This document describes the processes, the processing pipelines and the main design decisions of Lecturiend.
Measured results and their conditions are listed in [BENCHMARKS.md](BENCHMARKS.md).

## Processes

| Process | Responsibility |
| --- | --- |
| Main (Electron) | Windows, settings, model downloads, database, export, supervision of all other processes |
| Recorder (utility process) | Writes audio to disk; has no other task |
| Engine (utility process) | Follows the recording: recognition, refinement, translation control, speaker tracking |
| Probe (utility process) | Lists graphics cards and tests speech libraries; ends immediately. A faulty driver cannot affect the main process |
| `lecturiend-helper.exe` (C) | Audio capture, media decoding, GPU memory and energy counters, supervision of child processes through a job object |
| `lecturiend-translate.exe` (C++) | Translation model for live sessions, controlled over stdin and stdout |
| `llama-server.exe` (llama.cpp) | Translation model for files and fallback for live sessions; bound to 127.0.0.1 with a random port and key |
| Renderer | Main window and floating captions; sandboxed, without access to Node.js |

```mermaid
flowchart TB
  A["Audio capture<br/>WASAPI"] -->|16 kHz PCM| W[("Recording<br/>WAV on disk")]
  F["Audio or video file"] -->|"Media Foundation,<br/>built-in Ogg support"| W
  W --> V["Voice activity<br/>Silero VAD"]
  V --> S["Streaming recognition<br/>Nemotron 3.5 ASR"]
  W --> P["Speaker tracking<br/>Nemotron 3 Diarization, CAM++"]
  S -->|live text| U[Captions]
  S --> G[Segmenter]
  G -->|audio of one sentence| R["Refinement<br/>Cohere Transcribe, Qwen3-ASR"]
  R --> T["Translation<br/>Hy-MT3"]
  S -->|open sentence| T
  T --> U
  P -->|speaker| U
  U --> D[("SQLite")]
```

The engine process loads its native libraries from the engine selected at startup:

```mermaid
flowchart LR
  M["Engine manager<br/>(main process)"] --> C{"Signature, interface,<br/>checksums, test"}
  C -->|valid| X["Downloaded engine<br/>%LOCALAPPDATA%"]
  C -->|none or failed| B["Bundled engine<br/>installation folder"]
  X --> L["lecturiend-translate, llama-server<br/>transcribe.dll, ggml"]
  B --> L
  G["GitHub release<br/>engine-v*"] -->|"on request"| M
```

## Source layout

| Path | Contents |
| --- | --- |
| `src/main` | Main process: session control (`session.ts`), storage (`store.ts`, `open.ts`), settings, models, updates (`updates.ts`, `engines.ts`, `manifest.ts`), hardware configuration (`profile.ts`), power display (`power.ts`), import and export |
| `src/recorder`, `src/probe` | Entry points of the recorder and probe processes |
| `src/engine` | Live pipeline (`engine.ts`), file pipeline (`batch.ts`), models, segmentation, speakers, text processing |
| `src/renderer` | React user interface |
| `src/shared` | Types, IPC interface (`api.ts`), model catalog (`catalog.ts`), session planning (`plan.ts`), thread budget (`runtime.ts`) |
| `src/preload` | Bridge between renderer and main process |
| `native` | C and C++ components, the transcribe.cpp patch and third-party sources |
| `scripts` | Setup, native builds, license collection, release metadata, smoke test |
| `bench` | Benchmarks and scoring |
| `tests` | Unit tests |

## Recording and recovery

**The recording is the single source of truth.** Recorder and engine share only a file. Unprocessed audio remains on disk, so a slow
computer causes delay but neither memory growth nor loss of audio. A replacement engine resumes after the last finished caption
(`Store.resumePoint`). After repeated failures without progress it continues with Vulkan instead of CUDA, then on the processor; if that
fails as well, recording continues alone. A session interrupted by an application crash is marked as incomplete and can be completed from the history.

**Unresponsive processes are treated like crashed ones** (`session.ts`). Recorder and engine report every second. The recorder is replaced
after 15 s without a report, the engine after 90 s (240 s while loading models), and the translation backend after 75 s without a
response. Restart delays increase, and after six engines within ten minutes only recording continues. System sleep is excluded.

**Missing audio is reported.** A `Gap` stores position and duration of lost audio, and the interface indicates when no audio arrives.
Gaps are never filled silently.

**Audio devices** (`audio.ts`). A lost device is opened again; after three failures the Windows default device takes over, and the selected one is used again
when it returns. If it is listed but cannot be opened, attempts become less frequent, because each one interrupts the working device. The status area
names the device in use, a replacement, a muted or distorted microphone and the duration of missing audio.

**Data is never replaced without confirmation** (`open.ts`). `PRAGMA user_version` holds the schema version. A migration first copies the
database and then runs in one transaction; databases of later versions are rejected. A backup is created daily. If the database cannot be
read, the user chooses between the backup, a new database that lists all recordings found, and quitting. Damaged files are renamed, not
deleted. Settings are stored with a backup, because they contain the location of the data.

## Live pipeline

**Two recognizers.** The streaming model never revises emitted words, which keeps captions stable, but it is less accurate. After each
sentence, an offline model decodes the audio again and replaces the text once: Cohere Transcribe 2.0 in the balanced and high-quality
tiers, its smaller variant (nano) in the others.

**The second pass has to be credible, not similar.** `chooseTranscript` in `text.ts` compares both texts. A result that agrees with the stream is used. A result that differs strongly or is much longer needs
evidence of its own: a mean token probability of at least 0.65, a plausible speaking rate, no repetition and no letters of a script that belongs to neither language (mathematical symbols, Greek and accented Latin
letters are allowed). This matters most in Chinese lectures with English parts, where the stream writes little or nothing. If speech was detected but the stream stays empty (`unheardFrom` in `engine.ts`), the second
pass decodes the passage anyway. The token probabilities come from `native/transcribe.patch`; with an older engine, only agreement counts.

**Chinese uses different refinement models.** Qwen3-ASR recognizes distant Chinese speech more accurately. For files, a Cohere model still
provides word timestamps, glossary terms and protection against hallucinated text. In live sessions on a processor, Cohere nano
refines every sentence, and Qwen3-ASR 0.6B is consulted only if nano and stream differ in at least a fifth of the characters and nano is not almost certain
(`doubtful` in `engine.ts`). This step is omitted on battery power, with insufficient memory and during a backlog.

**Early detection of sentence ends.** When a speaker does not pause, the refinement model reads the open text every four seconds, on a
processor only if it is fast enough. Its result is kept (`heard`) until the stream has reached the same words, and compared again with every new word, so a boundary is
used as soon as possible and the same audio is not decoded twice. The position in the stream
is the one at which both complete texts differ least (`locateBoundary`), because speakers repeat phrases. If the stream has missed words behind it (`missedWords`), the audio is divided directly after the last word, so they belong to the next caption. A caption longer than 10 s may also end at a comma of this text; one without any usable boundary ends after 16 s. On a processor, refinement also starts 0.2 s
into a pause, before the end of the sentence is confirmed (`earlyDue`).

**A caption ends when the sentence is complete, not after a fixed pause.** The early second pass also reports how certain it is that the sentence is complete, as the
log-odds of its closing punctuation mark. `PAUSE` in `engine.ts` maps this value to the silence that ends the caption: a sentence that is certainly complete needs about 0.3 s, an uncertain one up to 3.5 s. Lecturers often stop
for one to three seconds within a sentence, for example while they write on the board, and a fragment such as "of a node" can neither be recognized nor translated reliably. Waiting does not
delay the text: during the pause, the open caption shows the complete translation of everything said so far. As soon as the speaker continues, the second pass hears both sides of the pause together and
ends the caption there if it finds a sentence end. The length limits count speech, not pauses (`spokenMs`). To avoid repeated work, a caption that has just been heard is heard again only
if at least 1.5 s of speech are new or the pause lasts (`REHEAR_MS`). The streaming recognizer emits the last words about one second late. The text of the second pass already contains them, so the caption does not
wait, and words that arrive afterwards are not repeated in the next caption (`withoutLate`). If the speaker continues before the caption has ended, the result is discarded and no audio is lost.
Without this information, for example with an older engine or on battery power without a graphics card, a constant pause of 0.64 s is used. While the assessment is still being computed, this constant pause does not apply (`awaited`).

**Live translation follows words, not a timer.** It runs after a number of new words, at the end of a clause and during a pause, when the
open sentence is translated completely. Captions show the text of the second pass as soon as it exists, continued by the stream (`openText`). The unstable end of the translation is shortened and dimmed.
[Translation](#translation) describes how earlier translations are reused.

**Work is reduced in order of importance.** With a backlog of 8 s, refinement and live translation are suspended. If more than four
sentences wait for translation, the newest is processed first. After the end of a recording, everything runs at full quality.

**Glossary terms are verified rather than boosted.** The published speech library has no glossary support for this model.
`native/transcribe.patch` adds it: text is decoded without boosting, and each candidate position is then scored with and without the term, supported by the acoustic similarity to earlier instances. `scripts/build-recognizer.mjs` builds the library from pinned
source. Without a compiler, the published library is used and terms are restored from the streaming transcript (`restoreTerms`).
In Chinese lectures, the second pass also receives the English side of the glossary, because many terms are spoken in English. Common words and words of one syllable are excluded (`distinctive`): they
are too short to be verified against the sound.

## Computation on the processor

The published ggml libraries multiply one row of weights with one or a few vectors and then add the lanes of every result. `native/ggml/lecturiend_cpu.cpp` replaces this for the
formats of the models used here (Q8_0, Q4_K, Q5_K, Q6_K, F16, F32):

- **Several vectors:** the vectors are interleaved, so that each lane of a register belongs to one result. Four rows and sixteen vectors are computed together, with AVX-VNNI where available and with AVX2 otherwise.
- **One vector**, as in the generation of text: codes stay in registers, and the weights are requested ahead of the hardware prefetcher. The speed is then limited by the memory.
- **Weights stay as they are in the model file.** F16 and Q8_0 weights that used to be widened to F32 when loading are multiplied directly, which reads a half or a quarter of the memory.
- **Threads** are kept between computations, and rows are handed out on demand, because the cores of hybrid processors differ in speed. Threads are not bound to cores: Windows already prefers the fast ones.

The results of the integer arithmetic are exactly those of ggml. `scripts/build-cpu.mjs` builds the libraries for AVX2 and AVX-VNNI. Processors with AVX-512 and those without AVX2 use the published libraries.

## Computation on graphics cards

Every engine uses graphics cards through Vulkan. For NVIDIA cards, an optional component adds the CUDA backend of ggml, once for each of the two ggml versions in use ([ENGINE.md](ENGINE.md)).

**One card, several interfaces.** The same card appears as a Vulkan and as a CUDA device, with a different number and name in each library. `shared/cards.ts` combines the entries by the UUID of the card.
A model is assigned a card and an interface (`Device`); the translator, which is a separate process, identifies the card by its PCI address. `lecturiend-helper` asks the driver for CUDA version and compute capability
without any component, so the application knows whether a download would be useful.

**Division of the work.** All models run on the graphics card if they fit into its free memory. With the same models and audio, no division between processor and graphics card needed less energy or was notably faster, because the card has to be awake in any case. If the memory is slightly too small, only the streaming model moves to the processor, where it keeps up with speech; the second pass and the
translation, whose speed determines the delay of the final caption, stay on the card. Next, a smaller tier is used, and only then the second pass is omitted. The requirements in `TIERS` were measured for complete sessions.

**Changes to the CUDA backend** (`native/cuda`):

- cuBLAS, which is larger than the application, is not used. `gemm.cu` implements the products that ggml requests from it, with tensor cores where the card and the data type allow it. The runtime of CUDA is linked statically.
- Kernels for data types and operations that no supported model contains are omitted, which reduces each library to less than half of its size and the time for loading it. Such operations are reported as unsupported.
- Recurring computations are recorded as CUDA graphs and started with a single call instead of one per operation.

Products of quantized weights (Q4_K, Q5_K, Q6_K, Q8_0) use integer arithmetic of the ordinary cores, not of the tensor cores. The interface therefore shows only the interface in use.

## Translation

**Changes on the screen.** Everything that has been displayed is read, so a caption changes only where its content changes:

- The unreliable end of a live translation is hidden and does not appear at the end of the sentence for a moment before the final text replaces it.
- If a caption is divided because a sentence end was found within it, the translation of the second part moves to the next caption (`sentenceBorder`).
- In the window, a caption remains the same element when it becomes final. `follow` in `ink.ts` compares the words, and only changed ones are drawn again.
- Restarted words ("they, they, they're") remain in the transcript but are not translated (`stripFillers`). A word that is audible at both sides of a caption border is written once (`withoutRepeated`).

`bench/stability.py` measures these changes.

**Incremental verification.** `lecturiend-translate` receives the previous translation as a draft and verifies several tokens per step.
A token of the draft is also retained if it is at least half as likely as the best one, so that the text does not alternate between equally good wordings. For words that the user has
already read, the limit is higher (`kReadSlack`), but the sum per sentence is limited (`kReadBudget`). This applies only while the sentence is spoken. The final translation remains in the transcript, so it has the normal limit and a small sum (`kFinalBudget`): with the higher one, a displayed "生成的" turned "less noisy release notes" into the opposite. With higher limits than these, the translations became measurably worse. There is no repetition penalty: it would also apply to numbers, names and terms that have to be copied.

**A translation belongs to one source text.** The engine keeps three uses of earlier translations apart:

| Use | Condition | Can it cause an error? |
| --- | --- | --- |
| Forced beginning of the next live translation | The new text continues the translated text word by word, and the speaker is not pausing | Only on the display, until the sentence ends |
| Draft | None | No, the model verifies every token against the present text |
| Final translation prepared during a pause (`guess`) | Text, context and terms are identical | No |

The final translation is never forced to begin like a live one. This was the cause of severe errors: the displayed text was cut inside a word or number, and the model had to continue it.

**Checks.** `verify.ts` compares numbers, negation, terms and length of source and translation, and looks for repetition, other scripts and parts of the prompt. A finding is a reason for doubt, not a proof: the sentence is translated
once more without context, and the version with fewer findings is used. A translation with findings does not become context for later sentences, so that one error does not cause others.

**Context as a conversation.** Preceding sentences are presented as a conversation that has already taken place. This allows the KV cache to be
reused and is more accurate than background text in the prompt. Hy-MT3 is a dedicated translation model that supports
terminology; only terms that occur in the sentence are included.

**Large numbers are converted by the application.** Chinese counts in units of ten thousand, English in units of one thousand, and the model often made mistakes between them: 三亿五千万 became "335 million".
`numbers.ts` computes the conversion and passes it to the model like an entry of the glossary. Vague amounts, fractions and idioms are left to the model. Chinese dates and small spoken decimals (零点零五) are converted in the same
way, because a wrong month or a missing zero would be a serious error.

**Term lists.** `packs.ts` downloads the lists named in `shared/packs.ts`, and `pack-formats.ts` converts each publisher's format, removes annotations and omits everyday words, whose
translation depends on the sentence. Lists are stored in the glossary table with the prefix `pack:` and marked `quiet`: they are used for translation only, because thousands of unspoken terms
would reduce recognition accuracy. `matchTerms` finds candidates by their first word, so that a sentence is matched in well under a millisecond.

## Speakers

**Sample-prompted tracking** (`speakers.ts`). The diarization model numbers speakers anew in every block of audio. A short voice sample of each known speaker therefore
precedes every block, which keeps identities stable over a whole lecture. A second model compares voices before an enrolled name is applied. Voices are anonymous numbers
until the user names them, are stored only locally, and are recognized in later sessions only after explicit enrollment. After a file or lecture,
every caption is compared with the average voice of each speaker (`recheck.ts`).

## File pipeline

`batch.ts` plans segments of up to 28 s with voice activity detection, ahead of recognition. The accurate model decodes four segments per batch.
Where the speaker did not pause, segments overlap by several seconds and are joined at a common word (`joinWords`). Four translation contexts run in
parallel, each covering 12 sentences. Speakers are detected in blocks of one minute.

An imported file is a session whose recording is created by extracting its audio (`decode.ts`), so pausing, recovery and retries are identical to
those of an interrupted lecture. Files wait in a queue and yield to live sessions. The engine keeps its models between files with
identical settings (`Kept`, `spare`) and ends when the queue is empty or a live session needs the memory.

**Second transcription.** A new transcript is created as a hidden session on the same recording. When it is complete, `merge.ts` divides both
transcripts at common cuts and takes each section from one of them. Sections with user edits are preserved, and the previous version is kept.

**Subtitles** are created during export (`subtitles.ts`): at most 42 columns per line, divided at suitable positions, with extended display
time where possible. The text itself is not changed.

## Session planning

`shared/plan.ts` considers free video memory, free main memory, installed models and tiers that could not keep up during the last seven days.
An unknown amount of free memory is distinguished from an exhausted one: if the graphics memory cannot be read, the usual tier is kept but optional models are
loaded only if they would fit beside typical other programs. Cards are matched by PCI address. With insufficient main memory, translation starts after recognition, so that both large models are never loaded together. An explicit
selection by the user is not changed. If less than about 900 MB of main memory is free, a live session only records, and recognition starts from the beginning when
memory becomes available.

## Hardware configuration

`profile.ts` describes the computer with `lecturiend-helper system` (processor, usable cores by kind, caches, instruction sets, memory, graphics drivers), which takes a few milliseconds, and derives the number
of threads of every model from it (`threadBudget` in `shared/runtime.ts`). Models that run at the same time wait for their slowest thread, so the budget depends on physical cores, counts efficiency cores less
and does not count simultaneous multithreading. The generation of single tokens is limited by the memory; it uses no more threads than the measured bandwidth justifies.

The result is stored in `%LOCALAPPDATA%\Lecturiend\profiles\runtime-profile.json`, never transmitted, and contains no serial numbers. The memory bandwidth is measured once, for about a second, when the computer
is idle and on mains power; the first start does not wait for it. The configuration is created again if the processor, the memory, a graphics driver or the engine changes, if the file is damaged, or at the request of
the user. After a lecture that could not keep up on the processor, a cautious one is used. The file also names the graphics card, its interfaces, the one in use and the required memory. Momentary values such as free memory, power source and backlog are not stored; planning and the pipeline read
them continuously. The application changes neither the power plan nor other settings of the system.

**Hardware in use.** The engine reports for every loaded model the device on which the library has placed it. The main process then lists the ggml libraries that the processes have actually loaded
(`lecturiend-helper modules`): ggml examines all variants and keeps only the one it uses. The title bar therefore shows what is running, not what would be possible.

## Engine bundle

The translation and speech runtimes form a unit with its own version, which can be updated without the application. [ENGINE.md](ENGINE.md) describes its contents,
the verification, the rollback and the release procedure.

## Updates of the application

`updates.ts` reads the list of GitHub releases at the request of the user, or at startup if this was enabled. A release that contains a signed manifest (`app-manifest.json`, `app-manifest.sig`) can be downloaded and
installed from within the application. Other releases are only opened in the browser.

- The signature uses the same Ed25519 keys as the engine but covers a prefix that names its purpose, so neither manifest is valid as the other. Size and SHA-256 of the installer are part of the signed manifest.
- An interrupted download continues where it stopped. The complete file is verified after the download and again immediately before it is started.
- The installer starts only after the user has confirmed it, and never during a session, a transcription or a download. Data and settings are not touched. If the previous version is still running at the next start, the user is informed.

## Power display

`lecturiend-helper energy` reads the energy counters of the processor package (Windows performance counters), the graphics card (NVML) and the discharge rate of the
battery. It needs no administrator rights and runs only while the values are used. Windows does not report the consumption of a single program, so
`shared/power.ts` estimates it as the increase over the median idle power before the session. A session that starts within ten minutes after the previous one uses the
same baseline until new idle samples exist, for at most four hours. Mains and battery have separate baselines. Samples during engine tests, downloads and the first
15 s after a computation are not idle samples, and intervals that contain system sleep are discarded. Without a baseline only measured values are shown, and the label names the components
they cover.

The helper also reports the computing time of all processes and of the application. If other programs use at least half a core more than before the session, their share of the additional processor
power is deducted. Their graphics load cannot be separated. Nothing is measured while the window is minimized or the screen is locked, except during a session. Cards that Windows switches off are read only while the models use them.

## Security

Renderers are sandboxed, have no Node.js access and are restricted by a content security policy. The main process verifies the sender of every
request, and only files exported by the application can be revealed in Explorer. Electron fuses restrict the packaged executable
to its own archive. Models are pinned to a commit and a SHA-256 checksum. Network access is limited to downloads of models, term lists and updates and to the
update checks. Engines and installers require a signature by a key that is part of the application.

## User interface

The window uses Mica, the system accent color and WinUI proportions. The floating bars refract the content below through an SVG displacement map
(`glass.tsx`). Fades use stepped timing and voice-driven motion runs at 15 frames per second, because a 240 Hz display would otherwise
composite every animation 240 times per second. Reduced motion and reduced transparency are respected.

## Language choice

Computationally intensive work runs in C and C++ on Vulkan, CUDA or the processor; scheduling is implemented in TypeScript. In a 40 s real-time profile, the main
thread of the engine was idle for 96.5 % of the time. A native scheduler could therefore save at most about 3.5 % of one core.
