# Architecture

```mermaid
flowchart LR
  A[WASAPI capture<br/>C helper] -->|16 kHz PCM| W[(Recording<br/>WAV on disk)]
  W --> V[Voice activity<br/>Silero]
  V --> S[Streaming recognition<br/>Nemotron 3.5]
  W --> P[Speaker tracking<br/>Nemotron 3 Diarization, CAM++]
  S -->|words as they are spoken| U[Captions]
  S --> G[Segmenter]
  G -->|one sentence of audio| R[Refinement<br/>Qwen3-ASR]
  R --> T[Translation<br/>Hy-MT3 in llama-server]
  S -->|unfinished sentence| T
  T --> U
  P -->|who said it| U
  U --> D[(SQLite)]
```

| Process | Contents |
| --- | --- |
| Main (Electron) | Windows, settings, model downloads, database, export, restarts the other processes |
| Recorder (utility process) | Writes the sound to disk and does nothing else |
| Engine (utility process) | Follows the recording: recognition, refinement, translation, speakers |
| `lecturiend-helper.exe` (C) | Microphone and loopback capture; job object that ends its children with the app |
| `llama-server.exe` (C++) | Translation model, bound to 127.0.0.1 with a random port and key |
| Renderer | Main window and floating captions, sandboxed, no Node access |

## Decisions

**The recording is the only source of truth.** Recorder and engine share nothing but a file. Whatever the engine has not
processed waits on disk, so a slow computer costs delay, not memory and not audio. When the engine dies, a new one continues
after the last finished caption (`Store.resumePoint`). When it fails twice without progress on the graphics card, it moves to the
processor; when that fails too, recording goes on alone. After a crash of the whole app the session is marked incomplete and
can be completed from History.

**Work is dropped in order of importance** (`engine.ts`). Behind by 8 s: no second pass, no live translation. More than four
sentences waiting: newest first. Once recording has stopped, everything runs at full quality.

**Every session is planned** (`shared/plan.ts`) from what is free now, not from the size of the card: free video memory, free
main memory, installed models, and whether a level could not keep up in the last seven days. With little main memory,
translation starts after recognition has ended, so both big models are never loaded together. On battery, optional work runs
less often. A level chosen by hand is not changed.

**Speakers are tracked by prompting with voice samples** (`speakers.ts`). The method, its accuracy and its limits are in
[RESEARCH.md](RESEARCH.md). Voices are anonymous numbers until the user names them, are stored only on this computer, and
are recognised in later lectures only if the user asked for that person to be remembered.

**Inference is native, scheduling is TypeScript.** All heavy work runs in C/C++ on Vulkan or the CPU. A CPU profile of the
engine's main thread over a 40 s real-time run showed it idle 96.5 % of the time, so rewriting the scheduler in Rust or C
could save at most about 3.5 % of one core and would not change latency.

**Two recognisers.** The streaming model never revises a word, which keeps captions calm, but it makes more mistakes. When a
sentence ends, a stronger model hears it again with the glossary and replaces the text once. If its output is empty, loops,
or strays too far from the stream, the stream's text stays (`text.ts`, `chooseTranscript`).

**Sentence ends are found early.** While someone speaks without pausing, the refiner reads the unfinished part every two
seconds. If it finds a finished sentence, that text is used at once.

**Live translation locks its prefix.** What two consecutive translations agree on is fixed and becomes the forced start of the
next one. The unsure tail is dimmed and shortened. This trades a little delay for much less flicker.

**A translation model, not a chat model.** Hy-MT3 was trained to accept terminology; only terms that occur in the sentence are
sent. Previous sentences are given as a conversation that already took place, which is both cheaper and more accurate than
background text ([RESEARCH.md](RESEARCH.md)).

**Vulkan.** One build covers NVIDIA, AMD and Intel without a CUDA download. The usual tier follows from
dedicated video memory (`catalog.ts`).

**Models are pinned** to a commit and SHA-256. Downloads resume and can use hf-mirror.com. Nothing else uses the network,
except "Check for updates" when it is pressed.

**Look.** Mica window, the user's accent colour, WinUI proportions. The two floating bars refract what scrolls under them with
an SVG displacement map (`glass.tsx`). Fades run in steps and voice-driven motion at 15 frames a second, because a 240 Hz
display would otherwise composite every fade 240 times a second. Reduced motion and reduced transparency are respected.
