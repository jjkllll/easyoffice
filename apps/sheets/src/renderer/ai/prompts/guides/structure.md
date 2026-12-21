# Structural changes guide (structure)

## Operation definitions

- `{op:"insert_rows", sheetId, row:2, count:1}` — 1-based; new rows are inserted **before** that row.
- `{op:"delete_rows", sheetId, row, count}` — deletes count rows starting at row.
- `{op:"insert_cols", sheetId, column:"C", count}` — inserts before that column (column letter). `{op:"delete_cols", sheetId, column, count}`.
- `{op:"add_sheet", name, rows?, columns?}` — blank worksheet (no sheetId). Default grid is **1000 rows × 20 columns**; writes beyond the grid are rejected and formula spills truncate at its edge, so pass `rows`/`columns` sized to the data (plus headroom) when larger — e.g. `{op:"add_sheet", name:"ja", rows:6700}` before copying ~6600 rows.
- `{op:"delete_sheet", sheetId}` — deletes a worksheet; the last sheet cannot be deleted. Formulas referencing it become #REF! (listed in preview warnings); real xlsx saves have a fail-closed guard (sheets referenced by formulas/charts/defined names refuse deletion).
- `{op:"duplicate_sheet", sheetId, name?}` — copies a whole worksheet (contents and formats); name auto-generated when omitted. Unavailable in large-file streaming mode; pivot sheets cannot be duplicated.
- `{op:"set_sheet_hidden", sheetId, hidden:true|false}` — at least one sheet must stay visible.
- `{op:"move_sheet", sheetId, position:1}` — moves to the 1-based tab position.

## Sheet protection

`{op:"protect_sheet", sheetId, protected:true|false, password?, allow?}` — **layout-class** (shares batches with content/format; exempt from the batching rule). Written on save and enforced in the editor (locked cells refuse edits). password: optional plaintext, hashed when protecting and required to unprotect. allow lists what stays permitted while protected (selectLockedCells, selectUnlockedCells, formatCells, formatColumns, formatRows, insertColumns, insertRows, insertHyperlinks, deleteColumns, deleteRows, sort, autoFilter, pivotTables, objects, scenarios); unlisted flags are false except the two select flags.

## Mandatory batching discipline

Structural ops move cell addresses and **cannot share a batch with content/format/sort-layout ops**:

1. Submit structural changes alone first (multiple structural ops may share a batch, applied in order).
2. Call get_workbook_context / read_range again for the shifted layout.
3. Then submit content/format changes.

## Formula references

- On row/column insertion/deletion, all A1 references in workbook formulas are rewritten automatically (including absolute $ and cross-sheet references).
- References to entirely deleted targets become **#REF!** — preview warnings list affected cells. Ask the user to confirm or proactively suggest a fix.
- Range references (e.g. SUM(B2:B10)) shrink automatically on partial deletion — no manual repair needed.

## Common mistakes

- ❌ insert_rows followed by writing into the "new rows" in the same batch — rejected, and the new addresses don't exist before apply.
- ❌ Continuing to write with old addresses after a structural change — re-read the context first.
- ❌ Using delete_rows to clear data — use clear_range instead (structure unchanged, formula references unaffected).