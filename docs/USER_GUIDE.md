# User guide

**English** | [简体中文](USER_GUIDE.zh-CN.md)

This guide applies to version 0.5.0.

## Installation

1. Compare the SHA-256 checksum of the installer with the [release notes](releases/0.5.0.md):

   ```powershell
   Get-FileHash .\Lecturiend-Setup-0.5.0.exe
   ```

2. Run the installer. Administrator rights are not required, and any installation folder can be selected. The installer is not code-signed, so Windows may display
   "Windows protected your PC". If the checksum matches, select *More info* and *Run anyway*. Do not disable Defender or SmartScreen.
3. On first start, select the language spoken in your lectures and download the models (2.6 to 9.9 GB, depending on the computer and the language). Interrupted downloads
   can be resumed. A mirror for users in China is available.

After the download, Lecturiend works without a network connection.

**Requirements:** Windows 11, 64-bit; 16 GB of memory recommended. An NVIDIA graphics card with at least 4 GB of memory improves speed and accuracy but is not required.

## Live lectures

1. Select the audio source: *Computer audio* for online lectures, meetings and videos, or *Microphone* for lectures in the room.
2. Select *Start listening*. Dimmed text belongs to a sentence that is still in progress. It is corrected once when the sentence ends.
3. Select *Open floating captions* to display captions above other windows.
4. Select *Finish* at the end. After the last sentences have been processed, the session appears in *History*.

Make sure that the lecturer and the institution permit recording.

**"No sound is arriving"** means that nothing is being recorded at this moment. Check whether the microphone is disconnected, muted or blocked (Windows Settings > Privacy & security >
Microphone). The notice disappears when audio arrives again.

**The status next to the button for floating captions** names problems with the audio: the selected device is missing and another one is in use, the microphone is silent or distorted, or audio is
missing. When the selected device returns, it is used again automatically.

**Power.** The value in the title bar shows the measured power of processor and graphics card. During a session it is preceded by ≈ and shows an estimate of what Lecturiend adds: the present
power minus the idle power before the start. Start the application at least ten seconds before the first lecture so that this idle power can be measured; a session that follows within ten minutes uses the same value.
A considerably higher processor load of other programs is deducted, but their graphics load is included. Select the value for details and for what it covers. The display can be
turned off in *Settings*. On computers without the required counters it does not appear.

**Hardware in use.** While models are loaded, the title bar also shows whether they run on the processor or the graphics card, and with which instruction set or interface, for example *CPU · AVX-VNNI*, *GPU · Vulkan*, *GPU · CUDA* or, if the models are divided, *CPU + CUDA*.
The details list every model separately. The information comes from the running processes, so it also changes when Lecturiend has to move from the graphics card to the processor.

**CUDA for NVIDIA cards.** With a GeForce RTX 20, 30, 40 or 50 or a comparable card, *Settings* offers an additional component. It makes recognition and translation faster than with Vulkan and is optional:
without it everything works as before. It requires a graphics driver of version 580 or later, but no other software from NVIDIA. Lecturiend tests the component on your card before using it. If it fails later, the lecture
continues with Vulkan. *Remove* deletes it completely.

**Hardware configuration.** Lecturiend detects the processor, memory and graphics card and chooses the number of computing threads accordingly. The configuration is stored only on this computer and is renewed when the hardware or a driver
changes. *Settings > Detect again* discards it and measures again. A performance level that you have selected yourself is not changed.

During the first sessions after the installation or a graphics driver update, the NVIDIA driver compiles shaders in the background, and the value is considerably higher.

## Audio and video files

Open *History* and select *Transcribe files*, or drop one or more files onto the page. Source files are not modified. Jobs can be paused and continue after a restart of the
application. Files with copy protection (DRM) cannot be read.

## After the lecture

- **Edit:** Double-click the text. Edits are preserved during a second transcription.
- **Transcribe again in depth:** Processes the recording once more with the most accurate method. You can return to the previous version.
- **Speakers:** Select the name of a speaker to rename or merge speakers, or to remember the voice for later lectures. Ask the person for consent first.
- **Export:** SRT, WebVTT, Word, plain text, Markdown, CSV and JSON.
- **"Sound is missing"** marks periods that were not recorded, for example during system sleep.

## Glossaries

**Subject term lists.** Lists for 21 subjects can be downloaded on the *Glossaries* page and are active immediately. They come directly from their publishers: the National Academy for
Educational Research in Taiwan (terms of mainland China), the dictionary ECDICT and the terminology database of Synced (机器之心). They standardize translations in both directions, do not
influence recognition, and need no network afterwards. Turn on only the subjects of your course: a term can have a different meaning in another subject. Your own glossaries take precedence.

**Your own glossaries.** Enable built-in subjects, import CSV or TXT files, or extract terms from PDF, Word (.docx) and PowerPoint (.pptx) files. Review extracted terms before saving. Scanned PDF files contain
no text and cannot be used. Recognition uses the first 120 active terms, your own terms first; translation uses all of them.

## Data storage

| Data | Location |
| --- | --- |
| Recordings, transcripts, glossaries, voice samples, models | Data folder, named `LecturiendData` by default. *Settings > Storage* displays and changes the location |
| Settings and log | `%APPDATA%\Lecturiend`. The log is also available through *Settings > About > Open log folder* |

The log contains technical messages but no captions, titles or recordings. The application accesses the network only to download models, term lists and updates and to check for updates.

The transcript database is backed up daily. **Recordings are not backed up.** To create a complete copy, quit the application and copy the data folder.

If a database was damaged, the original is kept as `lecturiend.damaged-<date>.db` in the data folder. It still contains the previous content and can be deleted when it is no longer needed.

## Updating and uninstalling

- **Update:** Select *Check for updates* in *Settings > About*. A new version can be downloaded there; the download can be cancelled and continues where it stopped. After the signature and the checksum have been verified, select
  *Install*. Lecturiend closes, installs the update and starts again. This is not possible during a lecture or a transcription. You can also run the installer yourself. Transcripts and settings are
  preserved. Do not open the data with an older version afterwards.
- **Automatic updates** are off by default. Three options allow Lecturiend to check for updates at startup, to download a new version of the application, and to download a new engine. Nothing is installed without your confirmation.
- **Engine:** The part that runs the models has its own version in *Settings > About*. A new engine can be downloaded there and is used after a restart; the application and the models are not downloaded again. If it does not
  work, the earlier one is restored automatically; you can also select *Restore the earlier engine*.
- **Uninstall:** Use the Windows settings. Recordings, transcripts and models are **not** deleted. To remove them, delete the data folder and `%APPDATA%\Lecturiend`.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| Captions fall behind | Select a lighter performance level in *Settings* and close other programs that use the graphics card. The recording is not affected and can be completed later |
| Only recording, no captions | Very little memory was free. Recognition starts automatically when enough is available, or transcribe the session later from *History* |
| Captions without translation | With little free memory, translation follows after the lecture. If translation failed repeatedly, transcribe the session again from *History* |
| A model is damaged | The file has been removed. Download it again in *Settings* |
| Data cannot be saved or the disk is full | Free disk space as soon as possible. Audio is buffered in memory for up to 17 minutes |
| The drive with your data is not connected | Connect the drive and select *Try again*, or choose another folder to start afresh. If only the folder was deleted, the setup page opens |
| The database is damaged at startup | Restore the latest backup. Later lectures are listed as incomplete and can be transcribed again from their recordings |

To report a problem, include the version, the steps before the problem and the log files. Do not attach recordings, transcripts or course material.

## Known limitations

- Only English and Simplified Chinese are supported.
- A distant microphone approximately doubles the error rate. Very short Chinese sentences are often misrecognized.
- Overlapping speech is marked as several speakers but not separated. People who speak very little may not receive a number.
- Without a dedicated graphics card, final Chinese text may take 2 to 5 s.
- Bluetooth and USB device changes and system sleep have only been simulated.
- Computers with AMD graphics, with 8 GB of memory or without a dedicated graphics card have not been tested.
