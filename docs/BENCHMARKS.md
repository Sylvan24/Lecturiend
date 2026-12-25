# Benchmarks

This document contains the reproducible measurements of Lecturiend. The experiments behind them, including rejected approaches, are described in the
[research log](RESEARCH.md).

## Conditions

- **Computer:** Core i9-13980HX, GeForce RTX 4080 Laptop (12 GB), Windows 11, mains power, no other active programs unless stated otherwise.
- **English audio:** ACL 60/60 development and evaluation sets (CC BY 4.0), recorded conference talks on language processing with accented English, reference
  transcripts and Chinese translations. The development set was used for tuning. The evaluation set was not, but it has been measured repeatedly.
- **Chinese audio:** FLEURS (read sentences, CC BY 4.0) and AISHELL-4 (meetings with a distant microphone, Apache-2.0).
- **Method:** `bench/run.ts` plays the audio through the engine of the application and records every event. `bench/score.py` compares the events with the references.

**Definitions**

| Term | Definition |
| --- | --- |
| WER | Word error rate against the reference. Chinese is evaluated per character |
| Live, final | Text of the streaming model; text after refinement |
| Word latency | Time from the end of a spoken word to its display, median |
| Final translation | Time from the detected end of a sentence to its final translation, median and 95th percentile |
| Additional power, energy | Consumption of the CPU package and the GPU above idle, read from hardware counters (RAPL, NVML). Display, memory, fans and power supply are not included, so this is **not** the consumption of the whole computer |

The uncertainty of a single power reading is 1 to 1.5 W. BLEU scores of short excerpts vary by several points between runs.

The results describe this computer and these recordings. They are not a prediction for other hardware, rooms or speakers.

## Live sessions

First 60 s of the development set in real time with speaker tracking, English to Chinese:

| Tier | WER, live | WER, final | BLEU | Word latency | Final translation | Additional power, CPU package + GPU |
| --- | --- | --- | --- | --- | --- | --- |
| Balanced | 5.0 % | 1.4 % | 46.1 | 113 ms | 218 / 361 ms | 3.7 + 7.0 W |
| Light | 5.0 % | 1.4 % | 50.2 | 181 ms | 154 / 266 ms | 2.8 + 4.5 W |
| No graphics card, run 1 and 2 | 4.3 % | 1.4 % | 48.6 | 408, 411 ms | 601 / 1409, 614 / 1422 ms | 24.4 and 25.6 + 0 W |

Two further runs of the last row with other programs active showed a word latency of 1351 ms.

A 60 s sample indicates how the pipeline behaves, not a general error rate. On a more difficult passage of the evaluation set, the final WER was 10.6 % (balanced
tier, one run). An earlier version reached 6.1 % over 15 min of the development set (see [Earlier versions](#earlier-versions)).

Further results from earlier versions of the pipeline:

| Configuration | WER, live | WER, final | BLEU | Word latency | Final translation | Additional power |
| --- | --- | --- | --- | --- | --- | --- |
| Balanced, Chinese to English, read sentences | 13.1 % | 4.6 % | 20.1 | not available | 180 / 450 ms | 5.9 + 10.9 W |
| Processor restricted to 4 performance cores, 75 s | 3.1 % | 1.6 % | 53.4 | 1045 ms | 1790 / 3934 ms | not measured |

The second row is a **simulation** on a high-end processor. Memory bandwidth, cooling and power limits of a small laptop were not reproduced.

On other recordings, the processor-only tier required 23.8 W (English talks), 24.7 W (read Chinese) and 28 to 34 W (Chinese meetings) above idle. Live translation accounts for
approximately 8 to 9 W of this.

### Chinese meetings on the processor

Distant microphone, four meetings, 2 to 4 min each, one run:

| | Incorrect characters | Final translation, median | 95th percentile |
| --- | --- | --- | --- |
| With conditional third model | 14.4, 16.3, 16.9, 7.3 % | 1184 to 2084 ms | 2.1 to 3.8 s |
| Without | 21.1, 20.0, 20.7, 10.5 % | 1079 to 1850 ms | 2.0 to 3.1 s |

## File transcription

Complete recordings, balanced tier unless stated otherwise:

| Recording | Duration | Processing time | WER | BLEU | Additional energy per hour of audio |
| --- | --- | --- | --- | --- | --- |
| Conference talks, development set | 53 min | 55 s | 4.0 % | 58.9 | 2.1 Wh |
| Conference talks, evaluation set | 53 min | 54 to 66 s | 8.2 % | 58.6 | 2.0 to 2.4 Wh |
| Chinese, read sentences | 28 min | 33 s | 3.5 % | 25.2 | see correction |
| TED talks (TED-LIUM long-form test, CC BY-NC-ND, local use only) | 78 min | 96 s | 2.1 % | not available | see correction |
| Conference talks, no graphics card, fast model | 4 min | 42 s | 2.6 % | | |
| Conference talks, no graphics card, accurate model | 4 min | 74 s | 2.6 % | | |

> **Correction.** Earlier versions of this document reported 1.0 to 1.2 Wh per hour of audio. These values were too low, because the GPU had not returned to idle before the reference
> measurement. With idle power measured before program start and model loading included, the evaluation set requires 2.4 Wh. The values for read Chinese and TED talks were obtained
> with the old method and have been removed.

- **Queues:** Three files of 40 s took 8.8 s in one queue and 16.1 s individually, because models remain loaded.
- **Long recording:** An MP3 file of 3 h 33 min (the development set, repeated four times) was transcribed with a pause, a terminated engine, an intermediate live session, a terminated
  application and two restarts. The 2037 captions contained no overlaps, repetitions or untranslated text. The WER was 4.1 to 4.7 % in each repetition, the working memory of the
  engine 0.43 to 0.51 GB.

## Memory

| Video memory, peak | With refinement | Without |
| --- | --- | --- |
| High quality | 8.4 GB | 6.8 GB |
| Balanced | 5.1 GB | 3.4 GB |
| Light | 4.5 GB | 2.9 GB |
| File transcription, balanced | 6.2 GB | |

Without a graphics card, live sessions require 2.2 GB for the engine (1.7 GB without refinement, 3.4 GB with the accurate model) and about 2.1 GB for the translation backend.

## User interface

The interface used 0.4 % of the GPU while captions were running with glass effects enabled (Windows per-process counter, window outside the visible desktop). Opening a history entry with
4500 captions took 364 ms.

## Recovery

| Fault | Result |
| --- | --- |
| Engine process terminated | Captions continued after 5.5 s; the recording was identical to the source |
| Application terminated during a 28 s session | Missing captions completed within 6.4 s after restart |
| Page crashed | Restored within 4 s including transcript and clock |

## Earlier versions

Measured on 2026-12-23. Version 0.1.0 was measured while a 3D game used about half of the GPU, so its GPU latencies are not comparable.

| Version, tier, first 60 s | WER, live | WER, final | BLEU | chrF | Word latency | Final translation |
| --- | --- | --- | --- | --- | --- | --- |
| Later 0.1 build with speaker tracking, balanced | 5.0 % | 2.9 % | 48.8 | 49.2 | 172 ms | 267 / 388 ms |
| Later 0.1 build with speaker tracking, light | 5.0 % | 2.9 % | 52.6 | 51.6 | 179 ms | 214 / 398 ms |
| Later 0.1 build with speaker tracking, no graphics card | 4.3 % | 4.3 % | 49.3 | 48.9 | 509 ms | 900 / 1410 ms |
| 0.1.0, balanced | 5.0 % | 2.9 % | 48.5 | 49.7 | 175 ms | 504 / 1141 ms |
| 0.1.0, light | 5.0 % | 2.9 % | 52.1 | 50.9 | 176 ms | 484 / 731 ms |
| 0.1.0, no graphics card, no live translation | 4.3 % | 4.3 % | 42.5 | 40.2 | 466 ms | 1713 / 4325 ms |

| 15 min, balanced tier | WER, live | WER, final | BLEU | chrF | Final translation |
| --- | --- | --- | --- | --- | --- |
| Later 0.1 build with speaker tracking, 138 captions | 10.1 % | 6.1 % | 56.0 | 49.4 | 272 / 1207 ms |
| 0.1.0, 136 captions | 9.9 % | 6.0 % | 54.0 | 46.8 | 475 / 1726 ms |

During the first two minutes of the first run, other tests on the same GPU caused a backlog of 14 s, which was resolved automatically.

**Individual models**

| Speech recognition, 117 utterances | WER | Speed on the GPU |
| --- | --- | --- |
| Qwen3-ASR 1.7B | 6.8 % | 15x real time |
| Parakeet TDT 0.6B v3 (not used) | 8.0 % | 71x |
| Qwen3-ASR 0.6B | 8.8 % | 19x |
| Nemotron 3.5 ASR Streaming 0.6B | 10.3 % | 26x |

| Translation, 60 sentences | BLEU | chrF | Median time |
| --- | --- | --- | --- |
| Hy-MT3 1.8B Q8 with preceding sentences | 56.3 | 52.3 | 344 ms |
| Hy-MT3 1.8B Q8 without | 55.3 | not recorded | not recorded |
| Hy-MT3 7B Q4 with preceding sentences | 53.1 | 49.7 | 702 ms |

**Simulated small computers**, 32 s, processor restricted to the given cores:

| Cores | Word latency | Final translation |
| --- | --- | --- |
| 4 performance cores, before conversation context | 562 ms | 1930 / 2577 ms |
| 4 efficiency cores, before conversation context | 853 ms | 7588 / 9355 ms |
| 4 efficiency cores, with conversation context | 825 ms | 5567 / 6265 ms |
