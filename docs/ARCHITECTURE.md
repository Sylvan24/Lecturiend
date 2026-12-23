# Architecture

```mermaid
flowchart LR
  A[WASAPI capture<br/>C helper] -->|16 kHz PCM| V[Voice activity<br/>Silero]
  V --> S[Streaming recognition<br/>Nemotron 3.5]
  S -->|words as they are spoken| U[Captions]
  S --> G[Segmenter]
  G -->|one sentence of audio| R[Refinement<br/>Qwen3-ASR]
  R --> T[Translation<br/>Hy-MT3 in llama-server]
  S -->|unfinished sentence| T
  T --> U
  R --> D[(SQLite)]
  T --> D
```

| Process | Contents |
| --- | --- |
| Main (Electron) | Windows, settings, model downloads, database, export |
| Engine (Electron utility process) | Scheduling of audio, recognition, refinement and translation |
| `lecturiend-helper.exe` (C) | Microphone and loopback capture; job object that ends its children with the app |
| `llama-server.exe` (C++) | Translation model, bound to 127.0.0.1 with a random port and key |
| Renderer | Main window and floating captions, sandboxed, no Node access |

A crash of the engine does not touch the window or the saved transcript. The main process restarts it up to three times.

## Decisions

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

**A translation model, not a chat model.** Hy-MT3 was trained to accept terminology and background text, which glossaries and
previous sentences are passed as. Only terms that occur in the sentence are sent.

**Vulkan.** One build covers NVIDIA, AMD and Intel without a CUDA download. Automatic selection picks a tier from dedicated
video memory (`catalog.ts`).

**Models are pinned** to a commit and SHA-256. Downloads resume and can use hf-mirror.com. Nothing else uses the network,
except "Check for updates" when it is pressed.

**Look.** Mica window, the user's accent colour, WinUI proportions. The two floating bars refract what scrolls under them with
an SVG displacement map (`glass.tsx`). Fades run in steps and voice-driven motion at 15 frames a second, because a 240 Hz
display would otherwise composite every fade 240 times a second. Reduced motion and reduced transparency are respected.
