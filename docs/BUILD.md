# Building

Windows 11, 64 bit. Node.js 22.12 or later, git, CMake, Ninja and gcc (MinGW-w64). Without CMake, Ninja and gcc the published speech library is
used and glossary terms are only corrected afterwards.

```powershell
npm ci
npm run setup
npm run dev
```

`npm run setup` fetches llama.cpp by its checksum and builds the translator, the helper and the speech library from pinned source.
Run it again after every `npm ci`, which puts the published speech library back.

## Checks

```powershell
npm run typecheck
npm test
```

## Installer

```powershell
npm run dist
node scripts/smoke.mjs
```

`release/` then holds the installer, `SHA256SUMS.txt` and the list of parts (`.cdx.json`). Nothing is uploaded.

The build is repeatable, not identical bit for bit: versions and checksums of all parts are fixed (`package-lock.json`, `fetch-runtime.mjs`,
`build-recognizer.mjs`, `catalog.ts`), but the compilers are those of the computer and the installer contains the time.

**Trying the installer beside an installed Lecturiend.** The installer replaces the installed app. For tests give it another identity:

```powershell
npx electron-builder --win nsis --publish never -c.appId=io.github.sylvan24.lecturiend.selftest "-c.productName=Lecturiend Selftest" -c.directories.output=.dev/selftest
```

and start the app with `LECTURIEND_USER_DATA` set to a folder of its own.

## A release

1. Raise the version in `package.json` (`npm version --no-git-tag-version`), write `CHANGELOG.md` and `docs/releases/<version>.md`.
2. Go through [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).
3. Commit, wait for CI, build, check the installer.
4. Only with the owner's word: tag `v<version>`, make the repository or a release public, upload.

"Check for updates" reads the latest release from GitHub without a token, so it answers only once the repository is public.
It compares versions and opens the page; the app never downloads or runs anything by itself.

**Signing.** The installer is not signed. With a certificate, electron-builder signs when `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` are set
as secrets of the build. Neither belongs in the repository.
