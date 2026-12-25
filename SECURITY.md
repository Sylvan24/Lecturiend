# Security policy

## Supported versions

Lecturiend has not been published yet. Security fixes are applied to the current development version on the `main` branch. After the first public release, only the latest version will
receive fixes.

## Reporting a vulnerability

Do not disclose vulnerabilities in public issues, pull requests or discussions.

- If **Report a vulnerability** is available on the [Security page](https://github.com/Sylvan24/Lecturiend/security) of the repository, use this private form.
- Otherwise, open an issue that only asks for a private contact, without any details of the vulnerability.

A dedicated contact address has not been defined yet.

Please include:

- the affected version and component
- a description of the vulnerability and its possible impact
- steps to reproduce it, or a proof of concept
- the Windows version and relevant settings

Do not include private recordings, transcripts, voice samples, course material, databases or credentials. Use synthetic data to demonstrate the problem, and remove user names and paths from logs.

## Coordinated disclosure

Please allow reasonable time for investigation and correction before publishing details. Confirmed vulnerabilities are documented in the [changelog](CHANGELOG.md) once a fix is available. Reporters are credited
on request. There is no bug bounty program, and no fixed response time can be guaranteed.

## Scope

The following areas are of particular interest:

- parsing of untrusted files: audio, video, PDF, Word, PowerPoint, CSV and text files
- communication between renderer, main process and child processes
- model downloads and checksum verification
- the local translation server and its access key
- installation and removal
- unintended storage or disclosure of recordings, transcripts and voice samples

Vulnerabilities in Electron, llama.cpp, transcribe.cpp, sherpa-onnx, PDF.js or other third-party components should be reported to the respective project. Please also report them here if Lecturiend is
affected in a specific way.

## Security properties

- All recognition and translation runs locally. The network is used only for model downloads and update checks started by the user.
- Renderers are sandboxed, have no access to Node.js and are restricted by a content security policy.
- Models are verified with pinned SHA-256 checksums.
- The application does not download or execute updates.

Recordings, transcripts and voice samples are stored **unencrypted** in the data folder. They are protected by the permissions of the Windows account only. An attacker with access to the account or an
unencrypted disk can read them. The installer is currently not code-signed; verify its checksum before running it.
