# Content writing guide (writing)

## Operation definitions

- `{op:"set_cell", sheetId, address:"B2", value}` — single value (string/number/boolean/null); optional `expectedValue` for concurrency protection.
- `{op:"set_formula", sheetId, address, formula:"=SUM(A1:A10)"}` — formula, must start with =; optional `expectedFormula`.
- `{op:"clear_cell", sheetId, address}` — clears one cell.
- `{op:"set_range", sheetId, start:"B2", values:[[row1], [row2], …]}` — bulk write; values is a rectangular 2D array (every row same length; use null to clear; a shorter row leaves stale content behind), spreading right/down from start. Instead of start pass `range:"B2:D5"` matching the size exactly. Strings starting with = become formulas. Use set_range for contiguous regions; never split into many set_cell ops.
- **Rewriting existing table rows**: cover the full row span across the table's columns (or pair with clear_range) so no stale fragments remain.
- `{op:"fill_range", sheetId, source:"B2", target:"B2:B88588", sourceSheetId?}` — fill/copy (fill handle): source values and formulas tile across target; relative references shift per copy, `$` anchors stay pinned. To fill a formula/pattern down a column, write/verify source cells first, then fill. Source ≤2000 cells; target ≤200,000 cells and each dimension a whole multiple of source; an overlapping source must sit at target's top-left; `sourceSheetId` copies across sheets. Formulas re-scanning a large absolute range per copy (e.g. =SUM(B$2:B88588), lookups against big tables) are rejected — use relative references.
- `{op:"copy_range", sheetId, source:"A1:F5000", target:"H1", sourceSheetId?, filterColumn?, filterValues?}` — copy one block once, values and formulas; relative refs shift by offset, `$` pinned. On large streamed workbooks (cached-value mode) formulas run live within the shared engine budget; beyond it (or too expensive to evaluate) the copy writes current values and reports how many formula cells were frozen. `target` is top-left (or a range exactly source size). No tiling; source up to 200,000 cells; source and target must not overlap; `sourceSheetId` copies across sheets.
- **Filtered copy (row extraction)**: with `filterColumn` (absolute column letter in source) and `filterValues` (1–100 strings), copy only matching rows (text compare, trimmed, case-insensitive), compacted at target with no gaps, as static values (no formulas). `target` must be a single anchor cell. Works chunk-by-chunk on large streamed workbooks where FILTER-style formulas are rejected. To split a sheet: aggregate_range the column for distinct values/counts, add_sheet each target sized to count+header, copy header with plain copy_range, then one filtered copy_range per value anchored below the header. Zero matches fails with an error; exceeding target grid fails and reports rows needed.
- `{op:"move_range", sheetId, source:"A2:V14", target:"A1", sourceSheetId?}` — cut → paste as one op: copies like copy_range (values and formulas, relative refs shift, ≤200,000 cells), then clears source cells. sheetId is destination; sourceSheetId for another sheet. No overlap; source rows remain empty — use delete_rows/delete_cols in a separate structural batch if they should disappear.
- **Pick op by what changes**: for unchanged move/cut/relocate/transfer/"put these rows on that sheet", use ONE move_range (or copy_range if original stays). Rewriting with set_cell/set_range is only right when data changes on the way or geometry rules out a block op. Avoid cell-by-cell re-typing.
- `{op:"convert_to_values", sheetId, range:"B2:B88588"}` — freezes formulas into current computed values, ≤200,000 cells; only formula cells change. Use for "remove formulas but keep results", or before deleting referenced sources. Reads current grid state, so it cannot share a batch with formulas written into its range; write formulas, verify, then convert in a follow-up batch.
- `{op:"clear_range", sheetId, range:"A1:C10"}` — clears rectangular region (≤200,000 cells; whole columns ok).

Limit: at most 2000 expanded cell changes per batch — fill_range / copy_range / move_range / convert_to_values / clear_range / find_replace / format_range are exempt (up to 200,000 cells each).

## Formula rules

- Always leave calculations to formulas — never compute and hard-code; the table updates automatically when source data changes.
- No array-criteria formulas over large ranges: criteria/lookup functions receiving large ranges as per-element argument (e.g. distinct-count `SUMPRODUCT(1/COUNTIF(A2:A88588,A2:A88588))`) evaluate quadratically, freeze the app, are rejected. For distinct counts/frequencies use aggregate_range and report in text.
- Prefer relative/absolute ($) references over constants.
- Stay consistent with existing conventions (formulas, negative signs, etc.).

**Wrong** — hard-coded: `{ "op": "set_cell", "sheetId": "s1", "address": "B10", "value": 5000 }`
**Right** — computed: `{ "op": "set_formula", "sheetId": "s1", "address": "B10", "formula": "=SUM(B2:B9)" }`

## Share/percentage columns (total must be 100%)

- Keep full precision: use `=B4/SUM($B$4:$B$8)`; do not write rounded constants row by row (total displays 100.1% or 99.9%).
- Rounding belongs to display formatting (format_range's numberFormat, at least `0.000%`), not stored values.

## Values and units

- Ratios/growth rates/shares stored as decimals in (0,1) (0.1234 = 12.34%); a percent source like 26.64 is divided by 100 before writing.
- Keep units, decimal places and currency consistent within a column; note units in the header or title (e.g. "Amount (USD millions)").
- Dates: prefer ISO form (2026-07-23) plus a number format controlling display.

## Find & replace (find_replace)

`{op:"find_replace", sheetId, range:"A1:D50", find:"old text", replace:"new text", matchCase?, wholeCell?}`

- Replaces text values only: formula cells and numbers are untouched.
- Case-insensitive by default (matchCase:true enables sensitivity); wholeCell:true replaces only when the whole cell matches exactly.
- range is required, up to 200,000 cells (a whole used column is fine). Ranges ≤2000 cells expand into per-cell edits (preview/undo match manual input) and must be loaded first; larger ranges apply as one range-level scan that loads each region itself.