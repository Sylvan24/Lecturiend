# Changelog

Versions follow [Semantic Versioning](https://semver.org). Nothing has been published yet.

## 0.2.0-rc.1, 2026-12-24 (release candidate)

First candidate with an installer meant for others. The faults behind these changes are in [docs/DEFECTS.md](docs/DEFECTS.md).

### Protection of recordings and transcripts
- Transcripts from before the app marked corrections are kept for good when a lecture is transcribed again, and can be brought back.
- A copy of the database every day and before every change of its layout. A damaged database can be replaced by the copy; the damaged file is kept.
- Settings survive a power failure. A missing data folder is asked about and never replaced by an empty one.
- Sound waits in memory for up to 17 minutes while the disk is full.
- Moving the data folder either works completely or changes nothing.
- An edit made while the captions were renewed is given back and never put into another caption.

### Recording and recognition
- A recorder, engine or translator that hangs is replaced, not only one that crashes.
- "No sound arrives" is shown when that is so. Missing time is noted in the transcript.
- The app goes back to the chosen device when it returns, and copes with sleep.
- A damaged model is found and can be downloaded again.

### Files and course material
- Clear reasons for damaged files, files without sound and full disks. One bad file does not stop the others.
- Chinese PDFs, tables and text boxes in Word, and the order of slides are read correctly. Terms are found in Chinese text.

### App
- The page picks up a running lecture after a failure. Closing the window during a lecture asks first.
- A log without captions, titles or names of files; Settings opens its folder.
- Stricter rules for the pages and the packaged program; complete licence texts.
- Installer: no administrator rights, any folder, keeps recordings and transcripts when the app is removed.

## 0.1.0, 2026-12-24

Internal version, not published: live captions and translation, recording, speakers, glossaries, files, history and exports.
