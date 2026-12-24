# Benchmarks

## Current version, 2026-12-24

Core i9-13980HX, GeForce RTX 4080 Laptop (12 GB), Windows 11, mains power, nothing else running. "Extra power" is what the processor package
and the card draw above idle, read from their own energy counters; one such value is uncertain by 1 to 1.5 W. How it is measured, and
what was tried: [RESEARCH.md](RESEARCH.md) from section 6.

**Live**, first 60 s of the test audio at normal speed, speakers tracked:

| Tier | Error rate, live | after refinement | BLEU | Word to screen, median | Cut to final translation, median / 95th | Extra power: processor + card |
| --- | --- | --- | --- | --- | --- | --- |
| Balanced, English to Chinese | 5.0 % | 1.4 % | 47.8 | 108 ms | 230 / 423 ms | 5.4 + 12.8 W |
| Light, English to Chinese | 5.0 % | 1.4 % | 50.3 | 129 ms | 198 / 342 ms | 5.8 + 9.9 W |
| Processor only, English to Chinese | 4.3 % | 1.4 % | 50.5 | 494 ms | 3614 / 4958 ms | 15.5 W |
| Balanced, Chinese to English (read sentences) | 13.1 % | 4.6 % | 20.1 | * | 180 / 450 ms | 5.9 + 10.9 W |
| Processor, limited to 4 performance cores (75 s) | 3.1 % | 2.6 % | 53.4 | 478 ms | 1339 / 6972 ms | not measured |

Chinese is counted by character. \* The reference has no word times. BLEU of so few sentences moves by several points between runs.
The processor tier now refines too: a third of the errors, but the final translation comes 2.7 s later than before, with the live translation
on screen meanwhile. The former version had 2.9 % after refinement on a card and 4.3 % on the processor.

**Files**, balanced tier, whole recordings:

| Recording | Length | Time | Error rate | BLEU | Extra energy per hour of audio |
| --- | --- | --- | --- | --- | --- |
| Lectures, development set | 53 min | 112 s | 4.1 % | 59.2 | 2.1 Wh |
| Lectures, blind set | 53 min | 107 s | 8.2 % | 58.7 | 1.8 Wh |
| Chinese, read sentences | 28 min | 58 s | 3.7 % | 25.3 | 2.1 Wh |
| Lectures on the processor alone | 2 min | 30 s | 0.9 % ** | 54.1 | 4.1 Wh |
| The former way (live engine at full speed), development set | 53 min | 506 s | 5.4 % | 57.3 | 8.1 Wh |

\*\* An easy stretch; not comparable with the whole recording.

**A long file in the app**: an MP3 of 3 h 33 min (the development set four times). Reading it took 18 s. During the run it was paused, the engine was
killed, a live session was started in between, the whole app was killed, and it was restarted twice. The result: 2037 captions, none overlapping,
repeated, untranslated or out of order, longest gap 2.1 s, error rate 4.1 to 4.7 % in each of the four passes. The engine's working memory stayed
between 0.43 and 0.51 GB, its reserved memory between 3.5 and 4.8 GB without a trend over the last two hours.

| Video memory, peak | with second pass | without |
| --- | --- | --- |
| High quality | 8.4 GB | 6.8 GB |
| Balanced | 5.1 GB | 3.4 GB |
| Light | 4.5 GB | 2.9 GB |
| File transcription, balanced | 4.8 GB | - |

Processor tier: engine 3.3 GB and translator 1.6 GB of main memory with refinement, 1.8 GB and 1.6 GB without.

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
