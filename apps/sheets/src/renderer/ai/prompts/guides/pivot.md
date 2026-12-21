# Pivot table guide (pivot)

## When to pivot vs. formula aggregation

- User asks for a "pivot table", or wants it interactive in Excel (drag fields, refresh) → **add_pivot** (real pivot table).
- User just wants "summarize by dimension" and will keep computing/charting from the summary → a formula aggregation table also works (fallback plan): real cell formulas that stay computable.

## Creating a pivot table (add_pivot)

`{op:"add_pivot", sheetId, sourceRange:"A1:F1000", targetCell:"H1", targetSheetId?, rowFields, columnField?, pageFields?, values:[{field, agg, showDataAs?, baseField?, baseItem?, name?}], name?}`

- **First row of sourceRange must be headers** (non-empty, mutually unique); rowFields/columnField/values.field use the header text.
- rowFields: 1–8 row dimensions (string or array, **outermost first**); multi-level rows group hierarchically with per-level subtotals. columnField: at most 1 column dimension (**when given, values may have only 1 entry**).
- values: `{field:"Amount", agg:"sum"|"count"|"average"|"max"|"min"|"product"|"countNums", showDataAs?, baseField?, baseItem?, name?}`, 1–8 entries; a values field cannot also be a row/column/page dimension; `name` overrides the "Sum of Amount" caption.
- showDataAs: `"percentOfTotal"` | `"percentOfRow"` | `"percentOfCol"` | `"percentOfParentRow"` | `"percentOfParentCol"` (next level up) | `"percentOfParent"` (base field's parent-level total) | `"difference"` (value − base item; blank on base item/totals) | `"percentDiff"` | `"percentOf"` | `"runTotal"` (running total along base field's items, restarting per outer member/other-axis group) | `"percentOfRunningTotal"` | `"rankAscending"`/`"rankDescending"` (RANK.EQ-style, ties share smaller rank) | `"index"`; percent modes default to 0.00% format.
- baseField/baseItem for base-field modes: baseField must be a row/column dimension header; baseItem is a member label of that field (required by difference/percentDiff/percentOf).
- pageFields (report filters, optional, ≤4): header names or {field, item}; render as "Field | (All)" rows above the table (plus a blank row); a chosen item restricts the whole report to matching source rows.
- targetCell: top-left of the output region, **must not overlap the source** (blank space right of source, or targetSheetId on a summary sheet).
- On apply, aggregated results (with subtotals and Grand Total) are written to the target cells immediately; on save, native pivot parts are written (refreshOnLoad), so the file opens in Excel as a live interactive pivot table.
- Limits: source ≤10,000 data rows × 200 columns; each row-dimension level ≤10,000 distinct members; cannot share a batch with row/column insertion/deletion or sheet management on source/target sheet (save first). The output region is protected after save — don't stack set_cell on it.

```json
{ "op": "add_pivot", "sheetId": "s1", "sourceRange": "A1:D500", "targetCell": "F1", "rowFields": ["Region", "Product"], "values": [{ "field": "Sales", "agg": "sum" }, { "field": "Sales", "agg": "sum", "showDataAs": "percentOfTotal" }], "name": "RegionProductSummary" }
```

## Refreshing existing pivot tables (refresh_pivot)

`{op:"refresh_pivot", sheetId}` — recomputes all pivot tables on the sheet from current source data.

- When **new categories** appear, the layout grows automatically: new members are appended at the end of their level (with subtotals for multi-level layouts) and the output region expands — the growth area must be empty or it errors and asks you to clear it first.
- Still failing with explicit errors: renamed headers/moved sources, calculated fields, grouped fields, value filters, and growth of compact (non-tabular) layouts. read_sheet_features lists each pivot's fields, source range and recomputability; existing pivot layouts are not modifiable and their output region is read-only.

## Fallback plan: formula aggregation table

For irregular data or when live formulas are needed, compute the grid with `SUMIFS`/`COUNTIFS`/`AVERAGEIFS`:

Single-dimension summary (sales by region): write headers `Region | Sales`, dimension rows `East/South/North/West`, then `{ "op": "set_formula", "sheetId": "s2", "address": "B2", "formula": "=SUMIFS(Sheet1!$C:$C,Sheet1!$A:$A,A2)" }`; fill B2 down to B5 (point criteria ranges at the source region/amount columns).

Two-dimension cross-tab (region × month): row headers = regions, column headers = months; each intersection uses double-criteria `=SUMIFS(src!amount, src!region, $rowHeader, src!month, colHeader$)` (note the `$` locking for filling).

Unknown dimension values: `read_range` the source column first, write the deduplicated values into headers, then attach SUMIFS.

## Companion steps

- After computing the summary, chart it per the `charts` guide (category comparison → column, share → pie).
- Apply `financial-formatting` currency formats to amount columns.
- Formula aggregation total rows: `=SUM(...)`, bold + light gray fill (add_pivot ships its own Grand Total).