# Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Scope

EasyOffice releases its Windows NSIS installer (`EasyOffice.Setup.<version>.exe`; built locally with spaces in the filename) through the
GitHub Actions release workflow in `.github/workflows/release.yml`. The installer is built from a
tagged commit in this public repository, uploaded to SignPath, signed, and downloaded back. The
SignPath artifact configuration slug is `windows-nsis`.

Bundled third-party components such as fonts and native libraries are distributed under their own
open-source licenses (see `NOTICE`, `LICENSE-UNICODE.txt`, `LICENSE-WORDNET.txt` and the generated
`THIRD-PARTY-NOTICES.txt`).

## Team roles

- **Authors (committers):** [jjkllll](https://github.com/jjkllll)
- **Reviewers:** [jjkllll](https://github.com/jjkllll) — changes from anyone who is not a committer are reviewed by a team member before merging.
- **Approvers:** [jjkllll](https://github.com/jjkllll) — every signing request is manually approved by an approver before SignPath signs a release.

All team members use multi-factor authentication for GitHub and SignPath.

## Release process

1. A maintainer pushes a `v*` tag.
2. `.github/workflows/release.yml` builds the Windows installer from that commit, records checksums and build provenance, and submits the unsigned installer to SignPath.
3. SignPath waits for manual approval by an approver, then signs the installer with the SignPath Foundation certificate.
4. The signed installer is published from that workflow run.

## Privacy

See [PRIVACY.md](PRIVACY.md). EasyOffice runs locally; documents stay on the user's machine unless the user explicitly sends content to an AI provider or another service they configured.
