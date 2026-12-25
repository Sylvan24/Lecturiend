# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses [Semantic Versioning](https://semver.org).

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

- Manual edits could be lost or assigned to the wrong caption after a second transcription
- Reopening a recording after an error could truncate it
- Terms in Chinese PDF files were split, Word tables were incomplete, and slides were read in the wrong order
- Damaged or silent files stopped the processing of a queue
- Long device names overlapped the arrow of the selection field
- An error was displayed at startup if the data folder of a previous installation had been deleted; the setup page now opens instead

The complete list is available in [docs/DEFECTS.md](docs/DEFECTS.md).

### Security

- Requests to the main process are accepted only from pages of the application
- Strict content security policy, sandboxed renderers and Electron fuses in the packaged application
- Deleted sessions and voice samples are also removed from backups

### Known issues

- The installer is not code-signed, so Windows SmartScreen may display a warning
- Real microphones over a complete lecture, device changes, and computers without a dedicated graphics card have not been verified
- Overlapping speech is not separated, and participants who speak little may not receive a speaker label
- See [docs/STATUS.md](docs/STATUS.md) for all known limitations

## [0.1.0] - 2026-12-24

Internal version, not published.

### Added

- Live captions and translation between English and Simplified Chinese
- Recording, speaker labels, glossaries, floating captions, history and export
