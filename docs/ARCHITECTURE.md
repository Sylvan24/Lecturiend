# Architecture

```mermaid
flowchart LR
  A[WASAPI capture<br/>C helper] -->|16 kHz PCM| W[(Recording<br/>WAV on disk)]
  F[Audio or video file] -->|C helper, Media Foundation| W
  W --> V[Voice activity<br/>Silero]
  V --> S[Streaming recognition<br/>Nemotron 3.5]
  W --> P[Speaker tracking<br/>Nemotron 3 Diarization, CAM++]
  S -->|words as they are spoken| U[Captions]
  S --> G[Segmenter]
  G -->|one sentence of audio| R[Refinement with glossary<br/>Cohere Transcribe 2.0]
  R --> T[Translation<br/>Hy-MT3 in llama.cpp]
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
| `lecturiend-helper.exe` (C) | Microphone and loopback capture; decoding of media files; job object that ends its children with the app |
| `lecturiend-translate.exe` (C++) | Translation model for live captions, over standard input and output. Checks the earlier translation instead of writing it again (RESEARCH.md, 27) |
| `llama-server.exe` (C++) | Translation model for files, and the fallback for live captions. Bound to 127.0.0.1 with a random port and key |
| Renderer | Main window and floating captions, sandboxed, no Node access |

## Decisions

**A process that hangs is treated like one that crashed** (`session.ts`). Recorder and engine report every second. The recorder is replaced after 15 s
without a report, the engine after 90 s (240 s while it loads models), the translator after 75 s without an answer. Pauses between attempts
grow, and after six engines in ten minutes only the sound is recorded. Sleep of the computer does not count.

**What was not recorded is said.** `Gap` notes the place and length of lost sound. Sound that arrives no more is shown at once. Nothing is filled in.

**Data is never begun anew without a question** (`open.ts`). `PRAGMA user_version` holds the layout. Before a change of it a copy is made, the change is one
transaction, and a later layout is refused. A copy is also made once a day. If the database cannot be read, the user chooses between the copy, a new
database that lists the recordings found, and quitting. The unreadable file is renamed, not deleted. Settings are kept twice, because they say where the data is.

**Pages are not trusted.** Sandboxed, no Node, a content policy that allows only own files, every request checked for its sender, and only files
exported by the app are shown in their folder. The packaged program runs only its own archive (Electron fuses).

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
sentence ends, a stronger model hears it again and replaces the text once: the 2B model on a card of 6 GB or more, its 450M sibling
("nano") otherwise. If its output is empty, loops,
or strays too far from the stream, the stream's text stays (`text.ts`, `chooseTranscript`).

**Chinese has its own second pass.** Qwen3-ASR hears distant Chinese better than Cohere (RESEARCH.md, 25). In files Cohere nano still supplies word times,
terms and a check against invented text. Live on a processor nano hears everything, and the small Qwen only the sentences where nano and the stream differ
in a fifth of the characters or more (`doubtful` in `engine.ts`; RESEARCH.md, 30). Not on battery, with little memory, or when the computer falls behind.

**Speakers are checked once more at the end** of a file or a lecture (`recheck.ts`): each caption against the average voice of everybody in the recording. Found late means wrong early (RESEARCH.md, 31 and 35).

**A second transcript never touches the first until it is complete.** It is a hidden session on the same recording. Then `src/main/merge.ts` divides both where
they are cut between the same words and takes each part from one of them; parts the user corrected stay (RESEARCH.md, 29). The earlier version is kept.

**Glossary terms are checked, not favoured.** The published recognition library takes no glossary for this model. `native/transcribe.patch`
adds one: the text is decoded as usual, then each place where a term could begin is judged against the sound with and without the term
(RESEARCH.md, 15), and compared with how the same term sounded earlier in the session (RESEARCH.md, 20). `scripts/build-recognizer.mjs` builds the library from pinned source during `npm run setup`. If no compiler is found, the
published library stays and terms are put back where the streaming model heard them (`restoreTerms`).

**Sentence ends are found early.** While someone speaks without pausing, the refiner reads the unfinished part every four seconds, on a
processor only if it is fast enough. If it finds a finished sentence, that text is used at once. On a processor the second pass also starts
0.2 s into a pause, before it is certain that the sentence has ended (`earlyDue`).

**Live translation follows the words, not a clock.** It runs when enough new words have arrived, at a clause end, and in a pause, where the
open sentence is translated as a whole; that result is reused if the sentence ends there.

**Files are not treated as lectures.** `batch.ts` plans pieces of up to 28 s with voice activity alone, running ahead of recognition, and has the
accurate model hear four at a time. Where the speaker made no pause, pieces overlap by some seconds and are joined at a word that both heard
(`joinWords`). Four conversations are translated at once, each a run of 12 sentences. Speakers are found in blocks of a minute. An imported file is a session whose recording is made by copying its sound (`main/decode.ts`), so pausing, crash recovery and
retries are those of an interrupted lecture. Files wait in a queue and give way to a live session (`main/session.ts`).
Between two files with the same settings the engine keeps its models (`Kept` in `batch.ts`, `spare` in `session.ts`). It ends when the queue is empty, and before a live session starts, because that needs the memory.

**Subtitles are made at export** (`main/subtitles.ts`): lines of at most 42 columns, long captions divided where the text allows it, time to
read added when nothing follows. The text itself is never changed.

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
