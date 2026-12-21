# Licence and rights

EasyOffice is a fork of GenOffice, which is Apache-2.0.

## What to keep in every distribution

- LICENSE (the Apache License 2.0 text) and NOTICE, including the upstream
  Copyright 2026 Mainfunc, Inc. line.
- LICENSE-UNICODE.txt, LICENSE-WORDNET.txt, LICENSE-OFL.txt and the vendored
  libeot MPL-2.0 license; electron-builder copies them into `licenses/` under
  the app's resources folder (see `apps/shell/electron-builder.cjs`).
- The modification statement in NOTICE: EasyOffice branding, package metadata,
  the AI provider catalog and packaging were changed.
- THIRD-PARTY-NOTICES.txt, regenerated per build with npm run notices (it is
  produced, not committed); it now also covers WordNet, Lobe Icons, libeot and
  U-2-Net, and falls back to curated license texts for packages that omit a
  LICENSE file from their npm tarball.
- Your own copyright line next to the upstream one in NOTICE (currently
  Copyright 2026 jjkllll).

## What you may not do

- Use the GenOffice or Genspark names, logos or domains as your product
  identity. Apache-2.0 section 6 grants no trademark rights.
- Ship the upstream signed binaries, the upstream update feed, or the
  @genspark/cli client as part of your product.
- Relicense the upstream Apache-2.0 files under a stricter licence; your own
  additions may carry any licence, but the upstream parts stay Apache-2.0.

## Third-party components you redistribute

| Component | Licence | Keep |
|---|---|---|
| Univer (spreadsheet core) | Apache-2.0 | NOTICE entry |
| PDFium | BSD-3-Clause | NOTICE entry |
| libeot port | MPL-2.0 | file-level copyleft: publish changes to those files if you edit them |
| Lobe Icons provider marks | MIT | keep the MIT notice in NOTICE/THIRD-PARTY-NOTICES; provider logos stay trademarks of their owners |
| U-2-Net / u2net-onnx model | Apache-2.0 (upstream) | weights are downloaded on demand, not bundled; check the conversion repo model card before redistribution |
| Liberation / Carlito / Caladea / Noto fonts | OFL-1.1 / Apache-2.0 | font licence texts; do not rename OFL fonts with a Reserved Font Name |
| WordNet (Slides thesaurus) | WordNet licence | LICENSE-WORDNET.txt |
| Unicode data | Unicode licence v3 | LICENSE-UNICODE.txt |

The set is checked by npm run licenses in CI; a new dependency outside the
allowlist fails the build on purpose.

## Signing and distribution

Release signing targets SignPath Foundation (see docs/signing.md). Signing
does not change any obligation above; it only tells the operating system who
built the file.

## Changes from upstream, in one place

1. Package scope @easyoffice/*, product name EasyOffice, app id
   com.easyoffice.app, CLI and protocol easyoffice, EASYOFFICE_* env vars.
2. The hosted Genspark AI provider, its model proxy and the bundled gsk client
   are gone from the shipping product; AI is BYOK only (OpenAI, Anthropic,
   Gemini, DeepSeek, local endpoints, ...). Sign-in UI is retained for the
   operator own identity
   backend via EASYOFFICE_AUTH_BASE_URL (when that variable is unset, legacy
   source code still defaults to the upstream Genspark host; always configure
   your own backend or leave sign-in unused for a public distribution).
3. Auto-update is off by default and points at your own feed once
   EASYOFFICE_UPDATE_URL is set.
4. New Image editor (layers, masks, marking, local AI cutout) and local-model
   management: GGUF catalog/download/import, hardware-fitted context windows,
   chat and decision model slots, System One decision routing, skill routing
   and prompt budgeting.
5. Editor/AI additions: unified run_command/list_commands coverage, Docs
   table formulas and import formats, Slides structured LLM routing and style
   presets, macro skill parameters, crash recovery, session restore, autosave.
6. Unused upstream README translations and screenshots were removed; a few
   legacy source strings and the `@genspark/cli` dependency remain for
   compatibility. `@genspark/cli` is NOT packaged in releases and must not be
   advertised; the root README is the source of truth for EasyOffice's
   BYOK-only behaviour.
7. The installer now ships the license/notice files under `resources/licenses/`,
   and the generated third-party notices include WordNet, Lobe Icons, libeot
   and U-2-Net.
