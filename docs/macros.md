# Macros

Macros are user-defined, hot-loadable actions written as JSON5. They are **data,
not code**: a macro composes capabilities the app already compiled in, so an
installed build can grow new buttons without loading third-party scripts.

## Where they live

- `<userData>/macros/<app>/<id>.json5` — user macros (hot-reloaded);
- built-in templates ship with the app and appear in the editor until you edit
  them (saving a template's id shadows the built-in copy);
- `<userData>/macros/logs/YYYY-MM-DD.ndjson` — one line per run, kept 30 days.

The macro bar lives above the AI composer in every editor. "Manage macros…" opens
the editor: the file is the interface (textarea + capability reference + dry run).

## File shape

```json5
// comments are kept: they are the user's annotations
{
  id: 'docs.weekly-format',
  app: 'docs', // docs | sheets | slides | pdf | markdown | html | image
  name: '周报一键排版',
  version: 1,
  requires: ['docs.ops@1'], // capability versions; a newer requirement refuses to load
  scope: 'document', // selection | document | block | sheet-range | slide | page | image | files
  inputs: [{ name: 'style', type: 'select', options: ['简洁'], default: '简洁' }],
  steps: [
    { kind: 'docOps', ops: [{ op: 'setFont', target: { scope: 'document' }, fontSize: 12 }] },
  ],
  requiresConfirm: ['write'], // write: asks once per session; destructive: every run
  origin: 'user',
}
```

## Step kinds

| kind       | runs in         | notes                                                                           |
| ---------- | --------------- | ------------------------------------------------------------------------------- |
| `docOps`   | docs window     | `apply_ops` vocabulary; one transaction/undo                                    |
| `sheetOps` | sheets window   | `propose_operations` DSL; `sheetId: "$active"` follows the open sheet           |
| `pdfOps`   | pdf window      | `apply_ops`; `pages: "$all"` expands to every page                              |
| `mdOps`    | markdown window | markdown op registry; target may be `"selection"`                               |
| `htmlOps`  | html window     | `str_replace`, `set_text`, `set_style`, …                                       |
| `imageOps` | image window    | rotate / flip / autoEnhance / filter / adjust / resize / crop / canvas / cutout |
| `cli`      | main process    | bundled `easyoffice` command allowlist, sandboxed roots                         |
| `fs`       | main process    | copy / move / rename / mkdir, never overwrites                                  |
| `ai`       | main process    | one non-streaming call through the active BYOK model                            |
| `aiAgent`  | main process    | tool-using agent step; disabled unless the macro opts in                        |

## Batch runs and AI steps

- `forEach` expands a folder into items and binds `${file}` (path/name/stem/ext/sizeBytes);
- file-only macros run up to **3 items in parallel**; a macro that touches the open
  editor stays serial;
- `${steps.<id>.data.*}` refers to an earlier step **within the same batch item**;
- AI steps count against a model-call budget (default 30 per run); a dry run never
  calls the model;
- after a batch with failures a "retry failed" button appears and re-runs only
  those items.

## Safety

- a macro can only name capabilities the app compiled in — the editor validates
  against the live catalog before it can be saved or run;
- file writes are confined to roots inside the folder chosen at run time; a step
  that declares roots outside it fails before touching disk;
- `destructive` macros ask on every run; model-authored macros ask on their first
  run; runs are one undo step in the editor and logged locally.

## Adding a macro surface to an app

1. register a capability provider: `validateXMacro`, `runXMacro(deps)`, catalog
   with `id@version` and a usage string (see `apps/*/src/renderer/macros/host.ts`);
2. add a bar adapter (`list`/`run`/`onChanged`) and mount it above the composer;
3. add an editor adapter (`list/save/remove/history/validate/reference/dryRun?`)
   and a `newMacroText` skeleton for that app;
4. write a fixture test: template parses, validates, runs (or dry-runs) with a fake
   host, and rejects an out-of-root write.

## Current limits

- cross-app macros (`app: "any"`) are rejected: they need a main-process router
  that can suspend a macro when the target window is not open;
- UI strings for the bar/editor are zh/en today; the shared i18n pass is pending.
