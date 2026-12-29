# Benchmarks

This document contains the reproducible measurements of Lecturiend and the conditions under which they were obtained.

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
tier, one run). An earlier version reached 6.1 % over 15 min of the development set.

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
| Chinese, read sentences | 28 min | 33 s | 3.5 % | 25.2 | not measured |
| TED talks (TED-LIUM long-form test, CC BY-NC-ND, local use only) | 78 min | 96 s | 2.1 % | not available | not measured |
| Conference talks, no graphics card, fast model | 4 min | 42 s | 2.6 % | | |
| Conference talks, no graphics card, accurate model | 4 min | 74 s | 2.6 % | | |

- **Queues:** Three files of 40 s took 8.8 s in one queue and 16.1 s individually, because models remain loaded.
- **Long recording:** An MP3 file of 3 h 33 min (the development set, repeated four times) was transcribed with a pause, a terminated engine, an intermediate live session, a terminated
  application and two restarts. The 2037 captions contained no overlaps, repetitions or untranslated text. The WER was 4.1 to 4.7 % in each repetition, the working memory of the
  engine 0.43 to 0.51 GB.

## Effect of individual techniques

| Technique | Conditions | Without | With |
| --- | --- | --- | --- |
| Verification of glossary terms, correct terms | Evaluation set, accurate refinement model | 57.9 % | 77.4 % |
| Verification of glossary terms, WER | Same run | 9.37 % | 8.75 % |
| Incremental translation, decoding steps | 100 s of English talks, processor only | 903 | 424 |
| Incremental translation, silence detection and passive waiting, additional processor power | Same recording, one run each | 35.2 W | 23.8 W |
| Term list of the matching subject, chrF of the translation | 416 sentences of the evaluation set, reference text as input | 50.80 | 51.74 |
| Term lists of unrelated subjects, chrF of the translation | Same sentences | 50.80 | 49.91 |

## Engine 1.1.0 on the processor

Engine 1.0.0 and 1.1.0 in alternation on the same laptop (Core i9-13980HX, package limited to about 30 W by the system, 5 threads per model, no graphics card used), median of four runs.
60 s of conference talks, 16 sentences with live drafts. Other programs used part of the processor.

| | 1.0.0 | 1.1.0 |
| --- | --- | --- |
| Live recognition, multiple of real time | 6.4 | 9.4 |
| Refinement of a sentence, median / 95th percentile | 517 / 558 ms | 255 / 271 ms |
| File recognition, multiple of real time | 11.6 | 21.1 |
| Translation, tokens read / written per second | 116 / 20.7 | 215 / 28.4 |
| Draft of the live translation, median / 95th percentile | 299 / 1311 ms | 220 / 745 ms |
| Processor package energy per second of audio: live recognition / file | 4.8 / 2.7 J | 3.3 / 1.6 J |
| Working memory of the translation backend, peak | 2.1 GB | 1.7 GB |

- **Complete live sessions** at real-time speed, one run of 90 s each: the final caption appeared 0.87 s instead of 1.35 s (English) and 0.45 s instead of 1.94 s (Chinese) after the sentence had been cut, median.
- **Accuracy**, recordings not used for tuning: WER of 10 min of English talks unchanged (live 10.1 %, refined 7.2 %), character error rate of 11.5 min of Chinese 17.2 to 17.0 % live and 6.9 % refined in both
  versions. BLEU of 100 sentences into Chinese 54.1 to 55.2, of 80 sentences into English 24.3 to 24.4.
- **AVX2 without AVX-VNNI**, simulated on the same processor: live recognition 6.3 to 8.0, translation 94 / 19.6 to 154 / 26.4 tokens per second, one run.
- The energy is that of the processor package, not of the computer, and includes other programs. The effect on other processors was not measured. Processors with AVX-512 use unchanged libraries.

## Speakers

In files with one distant microphone and four to seven participants, 7 to 24 % of the words were attributed to the wrong speaker or to none (ten meetings). Live sessions are less
accurate; a second transcription improves the result.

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
