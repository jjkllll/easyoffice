# Contributing to EasyOffice

Thanks for your interest in contributing. EasyOffice is an Apache-2.0 fork of
GenOffice; contributions are welcome through GitHub issues and pull requests.

## Getting started

Requirements: Node.js 22.12+, npm 10+, Rust stable (`cargo`) for the Sheets
`.xlsx` sidecar, and platform build tools for packaging.

```bash
npm ci
npm run dev          # editors + shell against Vite dev servers
npm test             # unit tests across all workspaces
npm run typecheck    # TypeScript check across all workspaces
npm run lint         # ESLint
```

## Repository layout

- `apps/*` — the Electron apps: `docs`, `sheets`, `slides`, `pdf`, `markdown`,
  `html`, `image` and the `shell` that hosts them. Each workspace has
  `src/main`, `src/renderer`, `src/preload` and `tests/`.
- `packages/*` — shared TypeScript packages: document engines, `agent-core`,
  `ai-provider`, `ai-search`, `local-models`, `macros`, `pipelines`,
  `project-store`, `ui`, `i18n`, the CLI, and format converters.
- `apps/sheets/native/xlsx-engine` — the Rust `.xlsx` sidecar.
- `tools/` — repository checks and build scripts.

## Checks before opening a pull request

Every change must pass the checks in `.github/workflows/ci.yml`, in particular:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
```

Additional checks may be relevant to your change: `npm run check:theme-colors`
(UI CSS must use semantic tokens), `npm run check:docs-commands` (Docs ribbon and
context-menu entries must run shared commands), `npm run check:ai-coverage`,
`npm run licenses`, and the other `check:*` scripts in `package.json`.

## Conventions

- UI chrome colors must come from semantic tokens in `packages/ui/src/tokens.css`;
  document content colors stay hardcoded so exports are theme-independent.
- Docs menu/ribbon/context-menu actions share one command id and one handler; see
  `CLAUDE.md` and `docs/` for the full rules.
- New UI strings go into the per-domain locale shards; `zh` defines the key set
  and TypeScript enforces that sibling languages match.
- App main-process changes are compiled into the shell build; rebuild the shell
  before testing them. Dev-mode preload changes also need a rebuild.

## Pull requests and issues

- Open an issue for bugs or feature requests using the templates under
  `.github/ISSUE_TEMPLATE/`.
- Keep pull requests focused; describe what changed, why, and which checks you
  ran. Add or update tests for behavior changes.
- Never include API keys, private documents, local model weights, build
  artifacts, logs or personal data in commits or attachments.
- Report security issues privately as described in [SECURITY.md](SECURITY.md),
  not in public issues.
- By contributing, you agree your contributions are licensed under Apache-2.0
  and you will follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Preserve upstream copyright, license and NOTICE files.
