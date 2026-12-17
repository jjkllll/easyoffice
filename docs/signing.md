# Signing

EasyOffice ships **unsigned** today. The target is [SignPath Foundation](https://signpath.org/),
which signs open-source releases on its own certificate for free, so no paid CA
certificate is needed while the project stays Apache-2.0 and public.

## What is signed, and by whom

| Artifact | Today | With SignPath |
|---|---|---|
| `EasyOffice Setup <version>.exe` (NSIS) | unsigned | signed in CI after upload |
| `EasyOffice.exe` / uninstaller / `elevate.exe` | unsigned (inside the installer) | unchanged — the NSIS installer carries the payload |
| `native/xlsx-sidecar.exe`, `native/win-clipboard-helper.exe`, `ocr/win-ocr.exe` | unsigned | requires a second artifact configuration if you want them signed individually |

`apps/shell/electron-builder.cjs` has no signing configuration on purpose: an
unset `CSC_LINK` produces an unsigned build, and unset `EASYOFFICE_UPDATE_URL`
produces a build with no `resources/app-update.yml` (auto-update off).

## Onboarding checklist

1. Repository is public and OSI-licensed (Apache-2.0, `LICENSE` + `NOTICE` kept).
2. No paid edition and no enterprise-only directory (the upstream `ee/` is not carried).
3. The project has a public release in the form to be signed (push a `v*` tag; the release workflow publishes the installer and `SHA256SUMS.txt` to GitHub Releases).
4. The home page carries a Code signing policy with the SignPath attribution, team roles and privacy link; see [`CODE_SIGNING.md`](../CODE_SIGNING.md) and the README.
5. The maintainer has MFA enabled on GitHub and uses SignPath with MFA.
6. `npm ci && npm run build:all && npm run dist:win` builds from a clean checkout.
7. Apply at <https://signpath.org/apply> with the repository URL, the release workflow and the code signing policy link.
8. When approved, set these repository variables:

| Variable | Meaning |
|---|---|
| `SIGNPATH_ORGANIZATION_ID` | SignPath organization id |
| `SIGNPATH_PROJECT_SLUG` | Project slug (its presence enables the signing job) |
| `SIGNPATH_SIGNING_POLICY_SLUG` | Signing policy, e.g. `release-signing` |

and the secret `SIGNPATH_API_TOKEN`. The artifact configuration slug in
`.github/workflows/release.yml` is `windows-nsis`; recreate it in SignPath with
a single `.exe` artifact.

## Until signing is on

- SmartScreen shows "unknown publisher": More info -> Run anyway. The installer
  is unsigned, not tampered with.
- Verify the download against `SHA256SUMS.txt` from the same workflow run.
- Verify provenance (needs `gh`): `gh attestation verify "EasyOffice Setup <version>.exe" --repo <owner>/<repo>`.
- Do not enable `EASYOFFICE_UPDATE_URL` before signing: an unsigned update is
  refused by more machines than an unsigned first install.
