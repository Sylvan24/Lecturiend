# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses [Semantic Versioning](https://semver.org).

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
