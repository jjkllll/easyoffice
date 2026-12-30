# Building and packaging

## Requirements

- Node.js >= 22.12 and npm >= 10
- Rust toolchain (`cargo` on PATH) for the Sheets xlsx sidecar
- Windows: nothing else; NSIS is produced by electron-builder

## Local build

    npm install
    npm run typecheck
    npm run build:all
    npm run dist:win -w @easyoffice/shell

Output: `apps/shell/release/EasyOffice Setup <version>.exe` plus a `.blockmap`.
The version comes from `apps/shell/package.json`.

`npm run notices` runs inside `dist:win` first and writes
`apps/shell/build/THIRD-PARTY-NOTICES.txt`, which is packaged but not committed.

## Packaging behind a slow link to GitHub

electron-builder fetches Electron and the NSIS/7zip helpers from GitHub. Where
that times out, point it at a mirror for that one command:

    $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
    npm run dist:win -w @easyoffice/shell

Cached downloads live under `%LOCALAPPDATA%\electron\Cache` and
`%LOCALAPPDATA%\electron-builder\Cache`, so later runs are offline.

## Launching the packaged build from a terminal

If `EasyOffice.exe` exits at once with `bad option: --enable-logging`, the shell
you launched it from has `ELECTRON_RUN_AS_NODE=1` set (the CLI uses it). Clear
it first:

    Remove-Item Env:ELECTRON_RUN_AS_NODE
    .\apps\shell\release\win-unpacked\EasyOffice.exe

## What ends up where

- `apps/shell/release/win-unpacked/resources/`: `app.asar`, `modules/` (the six
  editors), `native/` (xlsx sidecar, clipboard helper), `ocr/`, `wasm/`, `cli/`.
- Runtime environments: `llama/`, `sd/`, `onnx/`, `voice-runtime/`.
- Bundled default models: `models/matting/u2netp.onnx` and
  `models/voice/paraformer-stream-zh-en/` (see
  [docs/bundled-models-design.md](bundled-models-design.md)). Stage them before
  packaging with `node tools/stage-bundled-models.mjs`; electron-builder checks
  the pinned manifest and fails the build if they are missing or changed.
- Windows native runtime DLLs: `win-runtime/` (MSVC C/C++ runtime +
  `vulkan-1.dll`, see
  [docs/windows-native-runtime-design.md](windows-native-runtime-design.md)).
  Stage them on Windows with `node tools/stage-windows-runtime-deps.mjs`.
- No `gsk/` (the upstream hosted-AI client is not shipped) and no
  `app-update.yml` unless `EASYOFFICE_UPDATE_URL` is set (see docs/updates.md).

## End-to-end tests

The Playwright suite launches the built shell with the dev Electron binary, so
build first:

    npm run build:all
    npm run fixtures                              # docs fixtures
    npm run fixtures -w @easyoffice/sheets        # sheets fixtures
    npx playwright test e2e/docs-clean-open-stays-clean.spec.ts --config e2e/playwright.config.ts

Video recording is off by default: Playwright's Electron screencast wedges the
launch on Linux, on macOS since 1.62, and on Windows hosts too (launch never
resolves). Set `EASYOFFICE_E2E_VIDEO=1` only where it is known to work.

Symptom of a missing fixture: `ENOENT ... apps/sheets/fixtures/generated/*.xlsx`
— run the sheets fixtures command above.## Cross-platform test plumbing

Windows has no `zip`/`unzip`, and several specs used them. Two fixes:

- `e2e/zip-utils.ts` — in-process JSZip helpers. Used where the spec called
  `execFileSync('zip', ...)` (a `.cmd` shim cannot be spawned without a shell).
- `e2e/bin/{zip,unzip}.cmd` + `zip-cli.mjs` — PATH shims for the specs that call
  `execSync('unzip -p ...')`. `e2e/playwright.config.ts` prepends that folder on
  win32, so no call site had to change.

Known offline-dependent failure: `settings-media-search` expects the pane's
"Test connection" to report "Enter an API key" within 15s. With the keyless
Parallel default the pane first performs a real network probe, so on a host
without outbound access every block stays at "Testing…" past that window.

## Runnable copies

- Installer: `apps/shell/release/EasyOffice Setup <version>.exe`
- Portable tree: `apps/shell/release/win-unpacked/EasyOffice.exe`

If packaging fails with `EBUSY ... resources\app.asar`, another process (an
earlier EasyOffice window, or the editor that spawned the build) still holds the
previous tree. Close every EasyOffice/electron process and repackage; as a
last resort build with `--config.directories.output=release2` and move that
`win-unpacked` into place once the handle is gone.
