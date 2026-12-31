# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses [Semantic Versioning](https://semver.org).

## [0.6.0] - 2026-12-31

Contains engine 1.5.0.

### Changed

- Captions are rewritten less often. The translator changes text that has already been read only for a clear reason, the final translation keeps the displayed wording only if it is almost equally good, and in the window only changed words are drawn again
- Pauses within a sentence, for example while a lecturer writes on the board, no longer divide it into fragments. The caption stays open and shows the complete translation of everything said so far
- The length limit of a caption counts speech, not pauses
- Speech that has just been recognized is not recognized again for a few new words
- Restarted words ("they, they, they're") are not translated. The transcript keeps them

### Fixed

- The hidden, uncertain end of a live translation appeared for a moment at the end of a sentence
- If a caption was divided, the translation of the second part disappeared and was written again
- A word at the border of two captions could be written in both
- If a speaker repeated a phrase or the live recognition had missed words, a caption could be divided at the wrong position, and the speech between both positions disappeared from the transcript
- A sentence that begins in the middle of continuous speech no longer loses or garbles its first words
- The complete caption was faded in again when its final text arrived, although most of it had not changed

### Development

- `bench/stability.py` measures how steadily captions can be read. `bench/replay.ts --quick` compares translation settings without audio. `bench/corrections.ts` checks that translations follow corrected numbers, negations and comparisons

## [Engine 1.5.0] - 2026-12-31

Update of the engine for version 0.2.0 and later. The CUDA component is unchanged.

### Changed

- The translator accepts the length of the text that has already been read and applies a higher tolerance to it. Earlier versions of the application do not use this function

## [0.5.0] - 2026-12-30

Contains engine 1.4.0.

### Added

- Checks of every final translation against its source: numbers, negation, terms, length, repetition and other scripts. If they find a contradiction, the sentence is translated once more without context, and the better version is used
- In Chinese lectures, English terms of the glossary are recognized as well, for example "semaphore" or "eigenvalue"
- Speech for which the live recognition writes nothing, such as English sentences in a Chinese lecture, is decoded by the second pass
- A quality report for benchmarks that separates omitted and invented speech, sentence beginnings and ends, numbers and terms, and held-out sentences for the meaning of translations

### Changed

- The final translation depends only on the final text, its context and its terms. Live translations are reused only while the text continues unchanged. At the end of a sentence, more of the displayed translation can therefore change than before
- Captions show the more accurate text of the second pass as soon as it exists, instead of only at the end of the sentence
- Corrections of the second pass are accepted by their probability instead of their length and similarity. Sentences that mix Chinese and English are no longer rejected because of this
- A translation with contradictions is no longer used as context for later sentences

### Fixed

- Final translations could contain invented numbers or fragments, because they were forced to continue a live translation that had been cut inside a word: a Chinese sentence about a saltwater crocodile became "The main 7 of brackish water"
- Small spoken decimals in Chinese (零点零五) were occasionally translated with a wrong number of zeros

## [Engine 1.4.0] - 2026-12-30

Update of the engine for version 0.2.0 and later. The CUDA component is unchanged.

### Changed

- The speech library reports the probability of every word of the second pass
- Translation no longer applies a repetition penalty, which also affected numbers, names and terms. Translations into English are slightly more accurate

## [0.4.0] - 2026-12-30

Contains engine 1.3.0.

### Added

- Optional CUDA component for NVIDIA cards (GeForce RTX 20 to 50 and comparable ones). Recognition and translation are faster than with Vulkan. It is downloaded only on request, signed like the engine, tested before use, and needs no other software from NVIDIA
- If the models do not fit completely into the memory of the graphics card, the streaming model runs on the processor and the second recognition pass remains active
- The display of the hardware in use distinguishes CUDA, Vulkan and models that are divided between processor and graphics card

### Changed

- Long sentences are divided at a comma instead of at an arbitrary position, and the end of a sentence is found earlier when the speaker does not pause. The second pass hears the same audio less often
- The required graphics memory was measured again. Cards with 4 and 6 GB now use the second recognition pass in live sessions
- If other programs use much graphics memory, a smaller installed tier with the second pass is preferred to a larger one without it

### Fixed

- One graphics card could appear as two devices if a library offered several interfaces to it
- Chinese dates are converted by the application, because the month was occasionally translated incorrectly

## [Engine 1.3.0] - 2026-12-30

Update of the engine for version 0.2.0 and later.

### Added

- The translation backend can use the CUDA component of version 0.4.0 of the application, and selects the graphics card by its address instead of its number

## [0.3.0] - 2026-12-29

Contains engine 1.2.0.

### Added

- Updates of the application: new versions can be downloaded, verified and installed in the settings. Interrupted downloads continue. Checks at startup and automatic downloads of the application and the engine are separate options and off by default
- The title bar shows the device and the instruction set or graphics interface that the models are actually using, with details for every model
- The number of threads is chosen by the detected processor and stored on the computer. *Detect again* in the settings renews it
- A benchmark for the translation of numbers, negation, conditions, terms and colloquial speech

### Changed

- A caption ends when its sentence is complete instead of after a constant pause, and its final text no longer waits for the last words of the live recognition. Complete captions and translations appear earlier. The last words of a sentence no longer begin the next live caption
- On battery power, live translation no longer uses the efficiency cores, which took twice as long and needed more energy
- Without a graphics card in use, graphics drivers are no longer loaded. Models load faster and need less memory
- The option to check for engine updates at startup now also covers the application

### Fixed

- Large numbers were often translated incorrectly from Chinese to English, for example 三亿五千万 as 335 million, because the two languages count in different units
- Hesitation sounds in Chinese (呃, 嗯) were translated

## [Engine 1.2.0] - 2026-12-29

Update of the engine for version 0.2.0 and later.

### Added

- The speech library reports how certain it is that a sentence is complete. Version 0.3.0 of the application uses this to end captions earlier

### Changed

- Live translation on battery power needs less energy
- The translation backend starts faster on the processor, because it does not load graphics drivers

## [0.2.2] - 2026-12-29

Contains engine 1.1.0.

### Fixed

- A check for updates during the first start after an engine update offered the engine that was just being activated

## [Engine 1.1.0] - 2026-12-29

Update of the engine for version 0.2.0 and later. Install it under *Settings > Check for updates* of the engine.

### Changed

- Recognition and translation on the processor are faster and use less energy, on processors with AVX2 or AVX-VNNI. The models, the settings and the use of a graphics card are unchanged
- The translation model starts faster and needs less memory, because its weights are no longer rearranged when it is loaded

## [0.2.1] - 2026-12-25

### Fixed

- After the details of the power display were opened, the window no longer reacted to the mouse, and the details could be closed only with *Esc*

## [0.2.0] - 2026-12-25

First final version of the 0.2 series. It contains all changes of the two release candidates and the following ones.

### Added

- Updates of the engine without a new version of the application. The application now contains the public key with which the updates are signed
- The engine workflow publishes a signed package directly after it has passed its tests

### Changed

- The power display names what a value covers: the estimate for Lecturiend, processor, graphics card, both together, or the discharge of the battery
- A considerably higher processor load of other programs is deducted from the estimated power
- The power is not measured while the screen is locked and no session is running

### Fixed

- The second of two consecutive sessions had no estimate of the additional power, because the idle power was measured again for each session
- Tests of the engine, translation of terms and downloads could be measured as idle power
- After a change between mains and battery, the power was compared with the idle power of the other source
- An engine update was not found if the five newest versions were incompatible, or if one newer release was incomplete or not correctly signed
- If the translation backend ended during its first computation, the session failed instead of using the second backend
- A model that stopped early in one segment of a file, for example in music, ended the transcription of the whole file
- A download source with a wrong file led to an unlimited number of repeated downloads
- The input level kept moving while a session was paused
- A session could start while the application was being closed

## [0.2.0-rc.2] - 2026-12-25

### Added

- Display of the processor and graphics power, with an estimate of the power and energy added by the application
- Engine bundle with its own version, signed updates, a test before use, and automatic and manual rollback. Downloads remain disabled until the publisher's key is part of the
  application
- Status of the audio input: device in use, replacement of a missing device, silent or distorted microphone, duration of missing audio
- Tools and a workflow for building engine packages

### Changed

- With very little free memory, a live session records first, and recognition starts when memory is available
- Hardware detection runs in its own process, so that a faulty graphics driver cannot end the application
- A device that is listed but cannot be opened is tried less and less often, and each outage is reported once
- Input levels are no longer sent to the floating captions or a minimized window

### Fixed

- A failed query of the free graphics memory was treated as an exhausted memory, and the processor was used although the graphics card was available
- With little main memory, the reserve for Chinese lectures resulted in a negative value and disabled the memory protection
- The memory reserve for Chinese was also required on cards that do not use the additional model
- Free graphics memory could be read from the wrong card if several were installed
- Interruptions of 1.5 to 2.5 s during a device failure or change were not recorded as missing audio
- After resuming a session that only records, the page displayed "Loading models"
- Selecting *Start* while a file was being prepared had no effect
- Models could be downloaded into the data folder while it was being moved
- The update check considered only the 30 most recent releases

## [0.2.0-rc.1] - 2026-12-25

Pre-release for testing.

### Added

- Live translation with incremental verification of earlier translations
- Transcription of audio and video files with a queue, pausing and recovery
- Second transcription of recorded sessions that preserves manual edits
- Term lists for 21 subjects, downloaded from their publishers and used for translation in both directions
- Speaker verification after the end of a recording
- Glossary support for the refinement models, and term extraction from Chinese documents
- Daily database backups and a recovery dialog for damaged databases, settings and missing data folders
- Reporting of audio gaps and of devices that deliver no audio
- Local error log without captions, titles or file names
- Installer that does not require administrator rights and preserves user data during removal
- License texts, checksums and a bill of materials for all distributed components

### Changed

- The model list shows the purpose of each model instead of its license
- Processes that stop responding are replaced in the same way as crashed ones
- Up to 17 minutes of audio are buffered in memory while the disk is full
- Relocating the data folder either succeeds completely or is reverted
- The selected audio device is used again after it has been reconnected
- The live page takes over a running session after a reload, and closing the window during a lecture requires confirmation

### Fixed

- *Check for updates* reported a connection error while only pre-releases were available
- Manual edits could be lost or assigned to the wrong caption after a second transcription
- Reopening a recording after an error could truncate it
- Terms in Chinese PDF files were split, Word tables were incomplete, and slides were read in the wrong order
- Damaged or silent files stopped the processing of a queue
- Long device names overlapped the arrow of the selection field
- An error was displayed at startup if the data folder of a previous installation had been deleted; the setup page now opens instead

### Security

- Requests to the main process are accepted only from pages of the application
- Strict content security policy, sandboxed renderers and Electron fuses in the packaged application
- Deleted sessions and voice samples are also removed from backups

### Known issues

- The installer is not code-signed, so Windows SmartScreen may display a warning
- Real microphones over a complete lecture, device changes, and computers without a dedicated graphics card have not been verified
- Overlapping speech is not separated, and participants who speak little may not receive a speaker label

## [0.1.0] - 2026-12-24

Internal version, not published.

### Added

- Live captions and translation between English and Simplified Chinese
- Recording, speaker labels, glossaries, floating captions, history and export
