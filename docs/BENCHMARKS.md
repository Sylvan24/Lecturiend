# Benchmarks

## Current version, 2026-12-24

Core i9-13980HX, GeForce RTX 4080 Laptop (12 GB), Windows 11, mains power, nothing else running. "Extra power" is what the processor package
and the card draw above idle, read from their own energy counters; one such value is uncertain by 1 to 1.5 W. How it is measured, and
what was tried: [RESEARCH.md](RESEARCH.md) from section 6.

**Live**, first 60 s of the test audio at normal speed, speakers tracked:

| Tier | Error rate, live | after refinement | BLEU | Word to screen, median | Cut to final translation, median / 95th | Extra power: processor + card |
| --- | --- | --- | --- | --- | --- | --- |
| Balanced, English to Chinese | 5.0 % | 1.4 % | 46.1 | 113 ms | 218 / 361 ms | **3.7 + 7.0 W** |
| Light, English to Chinese | 5.0 % | 1.4 % | 50.2 | 181 ms | 154 / 266 ms | **2.8 + 4.5 W** |
| Processor only, English to Chinese, two runs | 4.3 % | 1.4 % | 48.6 | 408 to 411 ms \*\* | 601 to 614 / 1409 to 1422 ms | **24.4 and 25.6 + 0 W** |
| Balanced, Chinese to English (read sentences, phase III) | 13.1 % | 4.6 % | 20.1 | * | 180 / 450 ms | 5.9 + 10.9 W |
| Processor, limited to 4 performance cores (75 s, phase IV) | 3.1 % | 1.6 % | 53.4 | 1045 ms | 1790 / 3934 ms | not measured |

Chinese is counted by character. \* The reference has no word times. BLEU of so few sentences moves by several points between runs.
\*\* Two runs with other work beside them showed 1351 ms. The processor row was 928 / 2306 ms in phase IV, on a computer at its power limit; most of the
difference is the quieter computer, not the program. The row for 4 cores is from phase IV; in phase III the two had 3614 / 4958 ms at 1.4 %, and 1339 / 6972 ms at 2.6 %. The first three rows are from phase VI.

Phase V, same recording: balanced 4.3 to 4.8 + 10.7 to 12.3 W, light 4.6 + 7.2 W, processor only 33.4 W. The saving comes from drafts that are checked instead of written again
(RESEARCH.md, 27). On other recordings the processor tier drew 23.8 W (English lectures), 24.7 W (read Chinese) and 28 to 34 W (Chinese meetings).
On a processor, drafts now cost about 8 to 9 W (25.5 W on average with them, 17.5 W without, one run without); in phase V it was 15 W.

**Live Chinese meetings on the processor**, far microphone, 2 to 4 min each, one run: 14.4, 16.3, 16.9 and 7.3 % wrong characters, cut to final 1184 to 2084 ms at the median and
2.1 to 3.8 s at the 95th percentile. Without the third model: 21.1, 20.0, 20.7 and 10.5 %, 1079 to 1850 ms and 2.0 to 3.1 s (RESEARCH.md, 30).

**Files**, balanced tier, whole recordings:

| Recording | Length | Time | Error rate | BLEU | Extra energy per hour of audio | Phase III |
| --- | --- | --- | --- | --- | --- | --- |
| Lectures, development set | 53 min | 55 s | 4.0 % | 58.9 | 2.1 Wh | 112 s, 4.1 %, 59.2, 2.1 Wh |
| Lectures, blind set | 53 min | 54 to 66 s | 8.2 % | 58.6 | 2.0 to 2.4 Wh | 107 s, 8.2 %, 58.7, 1.8 Wh |
| Chinese, read sentences | 28 min | 33 s | 3.5 % | 25.2 | 1.1 Wh (old method) | 58 s, 3.7 %, 25.3, 2.1 Wh |
| Four TED talks and an excerpt, never used before | 78 min | 96 s | 2.1 % | - | 1.1 Wh (old method) | not measured |
| Lectures, processor tier, quick model | 4 min | 42 s | 2.6 % | | | |
| Lectures, processor tier, 2B model | 4 min | 74 s | 2.6 % | | | |

**Correction.** Earlier versions of this page gave 1.0 to 1.2 Wh per hour of audio. That was too low: the card had not come to rest and drew 42 to 61 W while "idle", and this was subtracted.
Measured again with the idle power taken before the program starts (32 to 34 W for the card, model loading included), the engine of phase V needs 2.35 and 2.37 Wh and the present one 2.36 and 2.43 Wh, in turns:
no difference. The values for the other rows and for phase III were taken with the old method and are probably too low as well.
The TED recordings are TED-LIUM's long-form test (CC BY-NC-ND), used locally only.

**Phase VII** changed nothing here: 4.0 and 8.2 %, BLEU 59.2 and 58.7, 64 and 62 s; live 1.4 % after refinement on the balanced and processor tiers. Its energy readings were disturbed by other programs and are not given.
Several files in one queue no longer load the models again: three files of 40 s took 8.8 s instead of 16.1 s (RESEARCH.md, 36).

**A long file in the app**: an MP3 of 3 h 33 min (the development set four times). Reading it took 18 s. During the run it was paused, the engine was
killed, a live session was started in between, the whole app was killed, and it was restarted twice. The result: 2037 captions, none overlapping,
repeated, untranslated or out of order, longest gap 2.1 s, error rate 4.1 to 4.7 % in each of the four passes. The engine's working memory stayed
between 0.43 and 0.51 GB, its reserved memory between 3.5 and 4.8 GB without a trend over the last two hours.

| Video memory, peak | with second pass | without |
| --- | --- | --- |
| High quality | 8.4 GB | 6.8 GB |
| Balanced | 5.1 GB | 3.4 GB |
| Light | 4.5 GB | 2.9 GB |
| File transcription, balanced (phase IV, four translations at once) | 6.2 GB | - |

Processor tier, live: engine 2.2 GB and translator about 2.1 GB of main memory with refinement by the quick model (3.4 GB with the 2B model), 1.7 GB for the engine without.

# Earlier versions

Measured on 2026-12-23. "Current" is the version with speaker tracking and conversation context. "Version 0.1.0" was measured
earlier the same day **while a 3D game used about half of the graphics card**, so its GPU delays cannot be compared; word error
rates, BLEU and the processor tier can. The numbers describe this machine and this test set, nothing else.

- Computer: Core i9-13980HX, GeForce RTX 4080 Laptop (12 GB), Windows 11
- Audio: ACL 60/60 development set (CC BY 4.0), real conference talks in accented English about language processing, with
  reference transcripts and Chinese translations
- Method: `bench/run.ts` plays the audio at normal speed through the engine that the app uses and records every event;
  `bench/score.py` compares them with the references

## Whole pipeline, first 60 s

| Version, tier | Word error rate, live | after refinement | BLEU | chrF | Word spoken to on screen, median | End of sentence cut to final translation, median / 95th |
| --- | --- | --- | --- | --- | --- | --- |
| Current, balanced | 5.0 % | 2.9 % | 48.8 | 49.2 | 172 ms | 267 / 388 ms |
| Current, light | 5.0 % | 2.9 % | 52.6 | 51.6 | 179 ms | 214 / 398 ms |
| Current, processor only | 4.3 % | 4.3 % | 49.3 | 48.9 | 509 ms | 900 / 1410 ms |
| 0.1.0, balanced | 5.0 % | 2.9 % | 48.5 | 49.7 | 175 ms | 504 / 1141 ms |
| 0.1.0, light | 5.0 % | 2.9 % | 52.1 | 50.9 | 176 ms | 484 / 731 ms |
| 0.1.0, processor only, no live translation | 4.3 % | 4.3 % | 42.5 | 40.2 | 466 ms | 1713 / 4325 ms |

All current runs track speakers at the same time; 0.1.0 could not. The high-quality tier was not measured in a valid way.

One minute holds only 8 to 10 captions, so differences of a few BLEU points mean nothing. The high-quality tier fell more than
a minute behind: it needs about 9 GB of video memory, which was not free next to the game and another test. This is
why automatic selection uses it only from 15 GB.

## Longer runs, balanced tier

| Length | Word error rate, live | after refinement | BLEU | chrF | Word to screen, median / 95th | Cut to final, median / 95th |
| --- | --- | --- | --- | --- | --- | --- |
| Current, 15 min, 138 captions | 10.1 % | 6.1 % | 56.0 | 49.4 | 102 ms / * | 272 / 1207 ms |
| 0.1.0, 15 min, 136 captions | 9.9 % | 6.0 % | 54.0 | 46.8 | 103 / 507 ms | 475 / 1726 ms |

\* During the first two minutes other tests on the same card held this run up by 14 s. It caught up by itself and was never more than 40 ms
behind from the third minute to the end. The translation server stayed at 2.1 GB for the whole run.

In 0.1.0 nothing was left untranslated and no "cannot keep up" notice appeared. The engine process stayed near 0.5 GB of memory.
The translation server grew from 2.0 to 3.2 GB, because it keeps old prompts in memory by default. That cache is now off:
in an 85 s run afterwards it levelled off at 2.1 GB. A full lecture with the fix has not been measured.

## Models on their own

| Speech recognition, 117 utterances | Word error rate | Speed on GPU |
| --- | --- | --- |
| Qwen3-ASR 1.7B (refinement) | 6.8 % | 15x real time |
| Parakeet TDT 0.6B v3 (not used) | 8.0 % | 71x |
| Qwen3-ASR 0.6B (refinement, light tier) | 8.8 % | 19x |
| Nemotron 3.5 Streaming 0.6B (live) | 10.3 % | 26x |

| Translation, 60 sentences | BLEU | chrF | Median time |
| --- | --- | --- | --- |
| Hy-MT3 1.8B Q8 with previous sentences | 56.3 | 52.3 | 344 ms |
| Hy-MT3 1.8B Q8 without | 55.3 | not recorded | not recorded |
| Hy-MT3 7B Q4 with previous sentences | 53.1 | 49.7 | 702 ms |

## Other

- Glossary: two terms with deliberately unusual translations were used in all 5 places where they occurred (30 s).
- Scheduling code: the engine's main thread was idle 96.5 % of a 40 s run.
- Interface: 0.4 % of the GPU while captions run with liquid glass on, by the Windows per-process counter. The window was
  outside the visible desktop during the test.
- Recovery: after the engine process was killed, captions continued 5.5 s later, and the recording was identical to the source.
  When the whole app was killed, the missing captions of a 28 s session were completed in 6.4 s after the restart. After the
  page was crashed, it was back within 4 s with transcript and clock intact.

## Small computers

| Setting | Word spoken to on screen, median | Cut to final translation, median / 95th |
| --- | --- | --- |
| 4 performance cores, before conversation context | 562 ms | 1930 / 2577 ms |
| 4 efficiency cores, before | 853 ms | 7588 / 9355 ms |
| 4 efficiency cores, current | 825 ms | 5567 / 6265 ms |

32 s each, 4 captions, on an i9 restricted to these cores. **This is a simulation**; memory, heat and power of a real small laptop
were not tested.

| Memory | |
| --- | --- |
| Processor tier, engine and translator, peak | 3.7 GB |
| Processor tier, translation after the lecture, peak | 2.6 GB |
| Video memory: balanced / without second pass | 5.8 / 3.5 GB |
| Video memory: light / without second pass | 4.1 / 3.0 GB |
| Video memory: high quality without second pass | 6.8 GB |

The methods behind these numbers and the ideas that failed are in [RESEARCH.md](RESEARCH.md).
