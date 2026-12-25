# Contributing

Thank you for your interest in Lecturiend. This document describes the development environment and the conventions for contributions. By participating, you agree to the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Scope

Lecturiend transcribes and translates lectures: in the room, on the computer, and from audio or video files. All processing is local. Please open an issue before starting work on a
larger change. The following are outside the scope of the project:

- cloud services, accounts, subscriptions or usage limits
- summaries, notes, chat, question answering and other study tools
- languages other than English and Simplified Chinese, for the time being

## Development environment

Requirements: Windows 11 x64, Node.js 22.12 or later, Git, CMake, Ninja and GCC (MinGW-w64).

```powershell
npm ci
npm run setup
npm run dev
```

Repeat `npm run setup` after every `npm ci`. Use a separate profile to protect your own recordings:

```powershell
$env:LECTURIEND_USER_DATA = "$PWD\.dev\user"; npm run dev
```

[docs/BUILD.md](docs/BUILD.md) describes the setup steps, environment variables and benchmarks. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the processes and the source layout.

## Code

- TypeScript is compiled in strict mode. `npm run typecheck` must succeed without errors.
- Follow the style of the surrounding code: two spaces, single quotes, no semicolons, explicit return types for functions.
- Prefer small, focused changes. Do not combine refactoring with functional changes.
- Validate all data that crosses a process boundary or is read from disk.
- User-visible text belongs in `src/renderer/src/i18n.ts` in both languages.
- Use `log()` for error messages. Never log titles, file names or transcript content.

### Comments

- Write comments in clear, concise English.
- Explain intent, constraints, invariants, concurrency, resource ownership and the reasons for non-obvious decisions. Do not restate the code.
- Use `/** ... */` for exported functions, classes and types whose purpose is not evident from the name.
- Refer to a section of the [research log](docs/RESEARCH.md) if a value is based on a measurement.
- Do not add change histories, personal notes or conversation to comments. This information belongs in the commit message.
- Do not modify files in `native/third_party`.

## Tests

```powershell
npm run typecheck
npm test
```

- Add a test for every bug fix and for new logic that does not depend on a model or device.
- Tests must not depend on model files, audio devices or a network connection.
- Changes to `store.ts` that affect the database schema must increment `SCHEMA`, extend `migrate` and include a migration test.
- For changes to native components, packaging or process control, also run `npm run dist` and `node scripts/smoke.mjs`.

Do not test the regular installer on a computer that contains real recordings. [docs/BUILD.md](docs/BUILD.md#testing-next-to-an-installed-version) describes how to build an installer with a
separate identity.

## Performance and accuracy

Changes that affect accuracy, latency, memory or energy consumption require measurements before and after the change. State the hardware, tier, recording, duration and number of runs. Verify tuned
values on recordings that were not used for tuning. Unsuccessful experiments are welcome in the research log.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) in English:

```
feat(translation): reuse context for incremental captions
fix(audio): recover capture after device disconnection
docs: update installation instructions
```

Common types are `feat`, `fix`, `docs`, `refactor`, `perf`, `style`, `test`, `build`, `ci` and `chore`. Write the subject in the imperative mood and explain the reason in the body if it is not
obvious.

## Pull requests

1. Create a branch from `main`.
2. Make sure that the type check and all tests succeed.
3. Update the documentation and `CHANGELOG.md` if users are affected.
4. Complete the pull request template, including effects on existing user data, performance and licenses.

## Reporting bugs

Use the [issue templates](https://github.com/Sylvan24/Lecturiend/issues/new/choose) and include the version, hardware, performance level and steps to reproduce. The log folder can be opened
under *Settings > About*. Report security vulnerabilities according to [SECURITY.md](SECURITY.md), not in public issues.

## User data

Never include private recordings, transcripts, voice samples, course material or databases in issues, pull requests, tests or commits. Use synthetic or freely licensed material for examples and state its
license.

## Dependencies

- Add a dependency only if it provides a clear benefit over a small local implementation.
- Permitted licenses must allow redistribution with an MIT-licensed application. State the license in the pull request.
- Pin versions and checksums of downloaded components, and add their license texts to `scripts/collect-redist.mjs` and [docs/LICENSES.md](docs/LICENSES.md).
- Do not commit binaries or model weights.

Contributions are published under the [MIT License](LICENSE).
