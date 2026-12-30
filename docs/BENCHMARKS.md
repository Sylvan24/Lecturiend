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

## Version 0.3.0 on the processor

Version 0.2.2 with engine 1.1.0 and version 0.3.0 with engine 1.2.0 in alternation, three runs of 75 s each in real time, no graphics card used, 5 threads per model (6 for reading in the translator of 0.3.0).
English: a conference talk with 14 sentences. Chinese: read sentences (FLEURS) with 8 sentences. The values of all three runs are given.

| | English, 0.2.2 | English, 0.3.0 | Chinese, 0.2.2 | Chinese, 0.3.0 |
| --- | --- | --- | --- | --- |
| End of the spoken sentence to its final caption and translation, median, s | 2.6, 4.1, 2.6 | 1.6, 1.5, 1.6 | 0.9, 0.8, 1.1 | 0.6, 0.4, 0.5 |
| End of the caption to its final version, median, s | 1.5, 1.6, 1.4 | 1.0, 1.1, 1.1 | 1.6, 1.4, 1.6 | 1.7, 1.0, 1.1 |
| The same, 95th percentile, s | 6.2, 6.2, 6.2 | 8.4, 8.4, 8.3 | 3.4, 2.5, 3.4 | 3.3, 2.0, 2.1 |
| Incorrect words or characters, live, % | 8.2, 8.2, 8.2 | 7.0, 7.0, 7.0 | 18.8, 17.2, 18.8 | 10.4, 8.8, 8.0 |
| Incorrect words or characters, final, % | 2.9, 2.9, 2.9 | 2.9, 2.9, 2.9 | 7.2, 6.0, 7.2 | 7.6, 6.4, 6.4 |
| Additional energy of the processor package per hour of audio, valid runs, Wh | 10.3, 9.9 | 10.2, 9.6 | 10.7 | 11.1, 10.2 |

- **Energy** did not change measurably. Runs in which other programs or the idle power changed are not listed.
- The higher 95th percentile in English is one sentence of 14 s, which is divided at the maximum length of a caption. Version 0.2.2 had joined it with the preceding sentence and therefore divided it earlier.
- The last word of a sentence in this comparison is the last word of a line of the reference subtitles. Such a line is not always a complete sentence.
- **Computing work, English:** the second pass heard 2.6 instead of 2.1 s per second of audio, because it now also decides whether a sentence is complete. The translator wrote 18 % fewer tokens.

**With the graphics card** (balanced tier), the same recordings, one run each: end of the spoken sentence to the final caption and translation, median, 1.7 to 0.9 s in English and 0.6 to less than 0.1 s in Chinese. Final errors 2.9 to 2.3 % and 6.4 to 5.6 %.

**Complete application** including its window, 0.2.2 and 0.3.0 in the order A B B A, power of the processor package above that of the open application without a session: speech 14.5, 15.2 W and 14.7, 14.9 W; silence 2.5, 3.4 W and 2.0, 2.3 W.
The window was outside the visible area. An open application without a session could not be distinguished from the idle computer (uncertainty 2 W).

**Translation** (Hy-MT3 1.8B Q4): in `bench/lectures.json`, which was written for this purpose together with the changes, 46 instead of 45 of 47 English and 38 instead of 36 of 40 Chinese sentences are translated correctly with the
conversion of numbers. In a separate set of 24 large amounts in 48 sentences, Chinese to English improved from 33 to 48 and English to Chinese from 46 to 48 correct sentences. chrF of 468 other sentence pairs is unchanged (49.4 into Chinese, 67.3 into English).

**Battery power:** live translation on efficiency cores, as in version 0.2.2, needed 1.6 to 2.4 times the energy of performance cores for the same requests (three runs each, one request every 1.2 s) and took twice as long. It is no longer used.
Measured on mains power; the effect on the battery life was not measured.

**Loading without a graphics card:** the translation backend is ready after 0.3 instead of 0.5 s and uses 40 MB less memory.

## Version 0.4.0 with CUDA

GeForce RTX 4080 Laptop GPU (12 GB, driver 621.47), balanced tier. The card also drives the display and never sleeps, so the cost of waking it is not included. Other NVIDIA cards were not available.

**Models on their own**, the same files and audio, median time in ms:

| Model | Audio | Vulkan | CUDA |
| --- | --- | --- | --- |
| Nemotron 3.5 ASR Streaming 0.6B | 20 s | 566 | 421 |
| Cohere Transcribe 2.0 | 30 s | 353 | 241 |
| Cohere Transcribe 2.0 nano | 30 s | 188 | 126 |
| Qwen3-ASR 1.7B | 28 s | 839 | 654 |
| Qwen3-ASR 0.6B | 28 s | 510 | 384 |

The recognized texts agree. Translation does not become faster with the small model: Hy-MT3 1.8B Q4 reads 9700 and 9400 tokens per second (prompts of 128 tokens) and writes 230 and 227. The 7B model reads 3337 and 3999, and writes 70.5
and 69.6. The first computation after the installation takes 14 s with Vulkan, because the driver compiles its programs, and 0.3 s with CUDA.

**Division of the work**, 55 s of a conference talk in real time, three runs, median [range]. Final word error rate 3.1 % in the first three rows:

| | End of the spoken sentence to the final translation, median / 95th percentile | Additional power, CPU package + GPU | Additional energy per hour of audio |
| --- | --- | --- | --- |
| Everything with Vulkan | 0.81 / 3.8 s | 4.4 + 5.8 W | 10.1 Wh [9.4 to 11.5] |
| Everything with CUDA | 0.85 / 5.0 s | 3.5 + 5.5 W | 8.9 Wh [8.8 to 8.9], two valid runs |
| Streaming model on the processor, rest with CUDA | 0.88 / 3.8 s | 7.3 + 4.1 W | 11.1 Wh |
| Everything on the processor, smaller models | 1.35 / 5.7 s | about 11 + 0 W | not comparable |

- CUDA shortens the time from the end of a caption to its final version from 274 to 205 ms, but the median from the end of a sentence hardly changes, because it is determined by the recognition of the sentence end.
- The higher 95th percentile with CUDA is one sentence that is correctly not divided in this case.
- Moving models to the processor did not save energy. It is done only if the memory of the card is not sufficient.

**Version 0.3.0 and 0.4.0**, 75 s of an English talk that was not used for tuning, three runs in alternation, median [range]. Other programs used the graphics card, so energy could not be compared:

| | 0.3.0, Vulkan | 0.4.0, Vulkan | 0.4.0, CUDA |
| --- | --- | --- | --- |
| End of the spoken sentence to the final translation, median, s | 1.26 [1.22 to 1.99] | 1.16 [1.08 to 1.18] | 1.10 [1.09 to 1.10] |
| The same, 95th percentile, s | 6.1 [6.1 to 15.8] | 6.1 [6.0 to 6.1] | 5.9 [5.8 to 5.9] |
| Caption cut to its final version, median, ms | 232 | 98 | 110 |
| Audio heard by the second pass per second of audio, s | 3.4 | 2.7 | 2.6 |
| Computing time of the second pass per second of audio, ms | 77 | 62 | 49 |
| Incorrect words, live / final, % | 5.9 / 2.9 | 5.9 / 2.9 | 5.9 / 2.9 |
| BLEU / chrF | 56.2 / 49.3 | 55.9 / 47.4 | 55.2 / 47.0 |

In 102 s of read Chinese sentences, both versions had 4.1 % incorrect characters.

**Without a graphics card**, three other English talks, 55 to 90 s each: the second pass heard 2.2 to 2.6 instead of 2.7 to 3.3 s per second of audio, and the median from the end of a sentence to its final translation was 2.0 to 2.4 instead of 2.4 to 2.6 s.
44 instead of 41 of 557 words were incorrect. Short parts of divided sentences give the small model less context. The translation scored higher in all three recordings (chrF 48.6 to 49.3, 38.6 to 41.0 and 41.0 to 43.6).

**Translation models**, 87 sentences in `bench/lectures.json`, translated correctly into Chinese / English, and time per sentence with CUDA: Hy-MT3 1.8B Q4 46 of 47 / 38 of 40, 109 ms; 1.8B Q8 46 / 38, 122 ms; 7B Q4 45 / 40, 268 to 290 ms.
The largest model is not generally better, so the selection for each tier is unchanged.

**Graphics memory of a session**, peak above the other programs: light 3.6 GB with Vulkan, 3.3 GB with CUDA, and 2.4 GB with the streaming model on the processor; balanced 5.2 and 5.1 GB; balanced for files 6.0 and 5.2 GB.

## Version 0.5.0, recognition and translation

Version 0.4.0 with engine 1.3.0 against version 0.5.0 with engine 1.4.0 on the same recordings, up to 120 s each, one run per version except where a range is given. `bench/sets.json` describes the recordings and their role. All of them are public recordings, not
lectures recorded with this application in a hall. Hesitation sounds are not counted. Mixed speech is evaluated by Chinese characters and English words.

**Incorrect words or characters in final captions:**

| Recording | Role | Graphics card, 0.4.0 | 0.5.0 | Processor only, 0.4.0 | 0.5.0 |
| --- | --- | --- | --- | --- | --- |
| Lecture, Indian English, 372 words | Held-out | 6.7 % | 6.2 % | 8.3 % | 8.3 % |
| Lecture, Indian English, 263 words | Held-out | 23.2 % | 23.6 % | | |
| Conference talk, 309 words | Regression | 2.6 % | 2.6 % | | |
| Conference talk, 247 words | Regression | 8.1 % | 8.1 % | 13.0 % | 12.6 % |
| Chinese conversation, 490 characters | Held-out | 6.3 % | 6.1 % | | |
| Read Chinese, 285 characters | Regression | 4.2 % | 4.2 % | | |
| Chinese with English, 412 units | Held-out | 16.7 to 18.0 %, three runs | **12.6 %** | 22.8 % | **18.7 %** |
| Chinese and English sentences in turn, 359 units | Development | 17.5 to 27.0 %, six runs | **8.4 and 8.9 %** | | |

Differences of a few words, as in the first six rows, also occur between two runs of the same version. The clear effect is limited to mixed speech, where the old version omitted whole passages. How many it omitted depended on small differences in timing, so its results vary strongly between runs.
The result is not better everywhere: in one sentence, "one year" was correct before and is wrong now.

**Text on the screen before the sentence is final** (Chinese, the two talks above): 6.7 to 4.1 %, 6.2 to 3.2 % and 20.2 to 9.3 % incorrect, because the result of the second pass is displayed as soon as it exists.

**Translation of the complete pipeline**, BLEU / chrF against human translations, graphics card. Single recordings vary by several points:

| Recording | 0.4.0 | 0.5.0 |
| --- | --- | --- |
| Conference talk 1, English to Chinese | 55.4 / 47.9 | 57.4 / 48.8 |
| Conference talk 2, English to Chinese | 54.5 / 46.4 | 52.7 / 44.9 |
| Read sentences, Chinese to English | 18.1 / 56.2 | 24.7 / 61.3 |

**Consistency.** Recognition results of 31 Chinese captions were replayed through both translation layers. Numbers that do not occur in the source: 9 before, 0 now. Final translations identical to an independent translation of the same text: 2
before, 20 now. The others differ in wording because their context differs. For 40 sentences per direction that grow word by word, BLEU rose from 51.1 to 55.7 into Chinese and from 36.8 to 38.7 into English.

**Meaning.** Numbers, units, negation, conditions, terms and code in `bench/lectures.json`: 46 of 47 into Chinese and 38 of 40 into English, as before. In 36 new sentences that were written after the changes (`bench/lectures-held-out.json`): 18 of 18
and 17 of 18. The one error, a decimal with a wrong number of zeros, was then corrected, so the second set is no longer unseen for this kind of number.

**English terms in Chinese speech.** 20 sentences by a synthetic Windows voice, 22 terms such as "semaphore" and "eigenvalue", with the built-in glossaries. This shows the direction only; a synthetic voice is not a lecturer:

| Terms recognized | Chinese terms only, as before | With English terms |
| --- | --- | --- |
| Smaller model (nano), clean / with noise and echo | 16 / 11 | 21 / 18 |
| Larger model, clean / with noise and echo | 22 / 18 | 22 / 20 |

With noise, the smaller model wrote 3 instead of 2 terms that had not been said. In two real recordings without such terms, none was added.

**Costs.** 75 s of conference talk 1 in real time, two runs each with CUDA: end of the sentence to the final translation 1.02 and 1.02 before, 1.09 and 1.06 s now (95th percentile 5.8 to 5.9 s for both); additional energy 10.2 Wh per hour of audio before (one
valid run), 11.4 and 10.5 Wh now, which is within the uncertainty. On the processor, computing time and delays did not change measurably. The displayed translation changes more often: 0.53 instead of 0.31 characters are erased
per character shown, mostly at the end of a sentence.

**Examined and not adopted:** high-pass filter, automatic gain and noise reduction (the direction differed between real recordings with a distant microphone), voting between several recognizers, preceding audio as context for the second pass, a different number of
context sentences, a hint about lectures in the prompt, and larger translation models as the default.

## Version 0.6.0, readable captions and lectures

Version 0.5.0 with engine 1.4.0 against version 0.6.0 with engine 1.5.0, balanced tier with CUDA, up to 120 s per recording at twice the normal speed, one run per version. `bench/sets.json` names the recordings.
Settings were chosen on the development recordings. Runs on the held-out ones revealed errors at the borders of captions, which were then corrected in a general way, so these recordings are no longer unseen for this kind of error.

**Definitions.** *Incorrect:* words, or characters and English words, that differ from the reference in the final captions. *Rewritten:* characters behind the first changed position that have to be read again, per character shown, including
the replacement by the final text (`bench/stability.py`). *Erased:* the measure of the earlier sections of this document, live text only (`bench/score.py`).

| Recording | Role | Incorrect, 0.5.0 | 0.6.0 | Rewritten, 0.5.0 | 0.6.0 | Erased, 0.5.0 | 0.6.0 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Algorithms lecture (MIT 6.006) | Development | 10.0 % | 8.7 % | 0.38 | 0.41 | 0.37 | 0.30 |
| Economics lecture (MIT 14.01) | Development | 13.0 % | 11.2 % | 0.39 | 0.42 | 0.20 | 0.25 |
| Conference talk 1 | Development | 2.6 % | 2.3 % | 0.49 | 0.38 | 0.35 | 0.18 |
| Conference talk 2 | Development | 8.5 % | 8.9 % | 0.42 | 0.41 | 0.32 | 0.34 |
| Read Chinese | Development | 4.1 % | 1.5 % | 0.35 | 0.30 | 0.33 | 0.26 |
| Chinese with English | Development | 11.8 % | 12.5 % | 0.45 | 0.49 | 0.37 | 0.31 |
| Probability lecture (MIT 6.041) | Held-out | 5.6 % | 5.6 % | 0.41 | 0.44 | 0.32 | 0.23 |
| Statistics lecture (MIT 18.650) | Held-out | 13.2 % | 14.4 % | 0.42 | 0.41 | 0.44 | 0.35 |
| Conversation, Indian accent | Held-out | 8.4 % | 8.7 % | 0.50 | 0.43 | 0.37 | 0.21 |
| Conversation, Nigerian accent | Held-out | 23.6 % | 21.0 % | 0.49 | 0.44 | 0.22 | 0.19 |
| Conversation, Romanian accent | Held-out | 12.4 % | 12.2 % | 0.48 | 0.48 | 0.37 | 0.30 |
| Lecture, Indian English 1 | Held-out | 23.5 % | 23.5 % | 0.48 | 0.37 | 0.33 | 0.20 |
| Lecture, Indian English 2 | Held-out | 6.7 % | 5.4 % | 0.51 | 0.46 | 0.32 | 0.23 |
| Chinese with English | Held-out | 14.3 % | 13.7 % | 0.47 | 0.47 | 0.41 | 0.34 |
| Chinese conversation | Held-out | 6.8 % | 7.4 % | 0.56 | 0.48 | 0.51 | 0.27 |
| Meeting 1, one distant microphone | Held-out | 18.4 % | 23.9 % | 0.48 | 0.48 | 0.39 | 0.33 |
| Meeting 2, one distant microphone | Held-out | 21.5 % | 21.9 % | 0.53 | 0.47 | 0.43 | 0.35 |
| Probability lecture, simulated lecture theater | Held-out | 8.3 % | 6.8 % | 0.54 | 0.40 | 0.46 | 0.32 |
| Statistics lecture, simulated lecture theater | Held-out | 25.1 % | 22.2 % | 0.34 | 0.43 | 0.35 | 0.40 |
| **Mean of the held-out recordings** | | **14.5 %** | **14.4 %** | **0.48** | **0.44** | **0.38** | **0.29** |

- **Recognition is not generally more accurate.** The recognition models are the same, and the held-out recordings have the same mean error rate. Differences of one or two percentage points correspond to a few words and also occur between two runs of the same version.
- **Less is rewritten while a sentence is spoken** ("erased") in 12 of 13 held-out recordings. Including the final text, 7 are steadier, 4 about the same and 2 less steady. A lower tolerance for the final translation costs steadiness but avoids errors, see below.
- **Worse:** the first meeting (18.4 to 23.9 %, other runs of this version 20.9 to 22.0 %), in which several people talk at the same time, and the steadiness of the statistics lecture with simulated echo.
- **Simulated lecture theater:** the lecture with the measured echo of a lecture room (Aachen, 10 m, from OpenSLR 28), babble at 12 dB and ventilation noise at 22 dB. This is not a recording in such a room.

**Whole sentences.** In the four MIT lectures, whose references contain punctuation, 69 % of the captions ended at the end of a sentence before and 85 % now, and 15 and 4 % ended neither there nor at a comma. An example from the algorithms
lecture, whose lecturer writes while speaking:

| Version | Captions |
| --- | --- |
| 0.5.0 | The key... / of a node / Is greater than or equal to. / The keys. / of its children. |
| 0.6.0 | And the maxi property says that the key of a node is greater than or equal to. / The keys of its children. |

The sentence is still divided once, and both versions recognize "maxi" instead of "max heap".

**Lost speech.** Longer captions exposed an old error: if a speaker repeated a phrase, a caption could be divided at the second occurrence although its text ended at the first one. During development this removed up to 21 words. After the correction, no passage of five or more
words that had been shown live is missing in the final text of the 19 recordings.

**Translation.** BLEU / chrF of the complete pipeline: conference talk 1 55.9 / 47.4 before and 55.8 / 47.2 now, talk 2 52.2 / 44.3 and 52.7 / 44.8, read Chinese into English 24.7 / 61.8 and 26.8 / 63.0. These differences are within the variation between runs. Meaning, `bench/lectures.json` and the held-out sentences
with the Q8 model: 47 of 47 and 18 of 18 into Chinese, 38 of 40 and 18 of 18 into English for both versions (measured before the last change of the tolerance, which does not affect translations without a draft). The translator prefers wording that has already been read. To verify that
this never retains an error, 56 sentences were first translated with a wrong number, negation or comparison and then corrected (`bench/run.mjs corrections`): all translations followed the correction. For the final text the tolerance is lower: an intermediate version kept a displayed
phrase and turned "generates less noisy release notes" into "fewer noise-free release notes". Dividing long sentences at a comma can still change a relation: "suggesting that it is effective" at the beginning of a caption became "建议" (to recommend).

**Processor only** (light tier, 75 s in real time, conference talk 1, algorithms lecture and read Chinese), means of three recordings:

| | 0.5.0 | 0.6.0 |
| --- | --- | --- |
| Incorrect | 5.2 % | 5.5 % |
| Rewritten / erased | 0.32 / 0.20 | 0.34 / 0.25 |
| Captions | 14 | 12 |
| End of a caption to its final translation, median / 95th percentile | 354 / 922 ms | 228 / 702 ms |
| Computing time of second pass and translation per second of audio | 60 + 177 ms | 63 + 176 ms |

Without a graphics card, captions are therefore longer and final sooner, but **not steadier**. The second pass hears the lecturer with many pauses more often (2.7 instead of 1.7 times).

**Latency** in real time (conference talk 1, 75 s, two runs each): the end of a sentence to its final translation took 1.05 and 1.13 s (median) before and 1.18 and 1.16 s now, 95th percentile 5.9 and 5.2 to 5.3 s. The live translation was 1.3 to 1.4 s and 1.2 to 1.4 s behind the words.

**Energy.** In the valid runs in real time (conference talk 1, 75 s, balanced tier, CUDA), processor package and graphics card needed 10.7 and 10.5 Wh per hour of audio above idle with version 0.5.0, and 8.7, 8.4 and 7.9 Wh with development versions of 0.6.0. The runs with the final version were
discarded because the idle power changed by more than 2 W, so a saving of the final version is **not verified**. These values are not the consumption of the whole computer.

**Models examined for this version.** Same pieces of 6 to 14 s of four MIT lectures, four accents and two meetings, with the glossary off, error rate over all English words:

| Model | Incorrect | Computing time per second of audio | |
| --- | --- | --- | --- |
| **Cohere Transcribe 2.0, Q5** (used) | **11.8 %** | 20.8 ms | |
| Granite Speech 5.0 470M TurboCTC, Q8 | 12.2 % | 6.0 ms | English only, 12.7 and 12.2 % instead of 9.9 and 10.0 % in two lectures |
| Parakeet Unified EN 0.6B, Q8 | 12.6 % | 10.7 ms | English only |
| Cohere Transcribe 2.0 nano, Q5 (used without a graphics card) | 12.7 % | 12.4 ms | |
| Nemotron Labs Unified, Q8 | 12.9 % | 11.8 ms | English only |
| Parakeet Ultra, Q8 | 13.0 % | 9.1 ms | |

As streaming model, Parakeet Unified had 9.1 % incorrect words in the four lectures instead of 11.4 %, but in this setting it writes words 0.8 to 1.1 s after they have been spoken, needs about three times the computing time and supports only English. For translation, Index-Translate 2B and TranslateGemma 4B
were compared with Hy-MT3 1.8B: into Chinese, 59 and 51 of 65 sentences were correct instead of 64, and BLEU was 46.2 and 42.3 instead of 52.6. Index-Translate was slightly better into English (55 instead of 52 of 58). No model was replaced.

**Examined and not adopted:** a glossary collected automatically during the lecture (even with all frequent terms known in advance, only 3 of 1085 words improved), forcing the final translation to begin like the displayed one (BLEU -4.6), and a higher tolerance for displayed
wording (stiffer and less accurate Chinese).

## Speakers

In files with one distant microphone and four to seven participants, 7 to 24 % of the words were attributed to the wrong speaker or to none (ten meetings). Live sessions are less
accurate; a second transcription improves the result.

## Memory

Values of an earlier version. For sessions of version 0.4.0 see above.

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
