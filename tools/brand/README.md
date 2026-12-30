# Brand assets

Everything visual is generated from two small scripts, so the mark can be
regenerated rather than hand-edited in six places.

| File | What |
|---|---|
| `make-icon.py` | draws the placeholder mark (blue rounded square, white E) at 1024 px and writes `icon.png`, `icon-512.png`, `icon-256.png`, `icon.ico` |
| `make-icon-set.py` | re-cuts `apps/shell/build/icons/*.png` from that master |
| `rebrand-strings.mjs` | one-shot wording sweep (EasyOffice -> EasyOffice) over the UI string tables |

## Where the outputs live

- `apps/shell/build/icon.ico` / `icon.png` / `icon-mac.png` — the app icon used by
  electron-builder for the Windows installer, the executable and the taskbar.
- `apps/shell/build/icons/*.png` — Linux icon set.
- `apps/docs/build/icon.*` — the Docs app icon for standalone builds.
- `apps/shell/src/renderer/src/assets/easyoffice-logo.svg` — the in-app wordmark.
  It is monochrome on purpose: dark themes invert it with a CSS filter.
- `apps/shell/build/*.ico` (docx, xlsx, pptx, pdf, md, txt, html, json) are the
  per-file-type icons; regenerate them with `node tools/gen-file-association-icons.mjs`
  after changing the renderer file tiles.
- `icon.icns` is still the upstream macOS icon: replacing it needs `iconutil` on a
  Mac. Until then a macOS build shows the upstream icon.

## Replace the placeholder

The blue E is a stand-in. Drop a 1024x1024 PNG over `tools/brand/icon.png`, rerun
both scripts and rebuild; nothing else references the old art.
