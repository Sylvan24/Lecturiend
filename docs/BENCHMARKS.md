# Benchmarks

Measured on 2026-12-23. **A 3D game was running and used about 40 to 60 % of the GPU and 4 GB of its memory in every
GPU test**, so an idle computer should do better. The numbers describe this machine and this test set, nothing else.

- Computer: Core i9-13980HX, GeForce RTX 4080 Laptop (12 GB), Windows 11
- Audio: ACL 60/60 development set (CC BY 4.0), real conference talks in accented English about language processing, with
  reference transcripts and Chinese translations
- Method: `bench/run.ts` plays the audio at normal speed through the engine that the app uses and records every event;
  `bench/score.py` compares them with the references

## Whole pipeline, first 60 s

| Tier | Word error rate, live | after refinement | BLEU | chrF | Word spoken to on screen, median | End of sentence cut to final translation, median / 95th |
| --- | --- | --- | --- | --- | --- | --- |
| Balanced | 5.0 % | 2.9 % | 48.5 | 49.7 | 175 ms | 504 / 1141 ms |
| Light | 5.0 % | 2.9 % | 52.1 | 50.9 | 176 ms | 484 / 731 ms |
| No graphics card (i9, CPU only) | 4.3 % | 4.3 % | 42.5 | 40.2 | 466 ms | 1713 / 4325 ms |
| High quality | not valid | | | | | |

One minute holds only 8 to 10 captions, so differences of a few BLEU points mean nothing. The high-quality tier fell more than
a minute behind: it needs about 9 GB of video memory, which was not free next to the game and another test. This is
why automatic selection uses it only from 15 GB.

## Longer runs, balanced tier

| Length | Word error rate, live | after refinement | BLEU | chrF | Word to screen, median / 95th | Cut to final, median / 95th |
| --- | --- | --- | --- | --- | --- | --- |
| 15 min, 136 captions | 9.9 % | 6.0 % | 54.0 | 46.8 | 103 / 507 ms | 475 / 1726 ms |

Nothing was left untranslated and no "cannot keep up" notice appeared. The engine process stayed near 0.5 GB of memory.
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
- Recovery: after the engine process was killed, captions continued 20 s later (models load again). After the page was
  crashed, it was back within 4 s with transcript and clock intact.
