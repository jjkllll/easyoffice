# Data tools guide (data)

All operations below are **layout-class**: they can share a batch with content/format ops, not with structural ops (row/column/sheet insertion/deletion). They work only on imported xlsx files; applied changes are recorded in the edit journal and saved by ⌘S.

**Before modifying existing settings, read_sheet_features first**: current filter range and column criteria, all conditional formatting rules, data validation rules, defined names, and the shape/image inventory.

## Hyperlinks

- `{op:"set_hyperlink", sheetId, address:"B2", target:"https://example.com"}` — target can be an in-workbook reference "Sheet1!A1" (# added automatically); bare domains get https:// prepended. The cell keeps its content and gets blue underlined styling.
- `{op:"set_hyperlink", sheetId, address, target:null}` — removes the link and link styling.

## AutoFilter

- `{op:"set_filter", sheetId, range:"A1:D100"}` — creates an AutoFilter (replaces an existing one); range's first row is the header.
- `{op:"clear_filter", sheetId}` — removes the AutoFilter.
- `{op:"set_filter_criteria", sheetId, column:"B", values:["East","South"]}` — checkbox criteria: rows whose **displayed text** is in values stay visible, others hidden. Requires an existing AutoFilter; values:null clears criteria. read_range the column first — text must match verbatim.

## Conditional formatting

`{op:"add_conditional_format", sheetId, range, rule}` — rule by kind:

- `{kind:"number", operator:"greaterThan"|"greaterThanOrEqual"|"lessThan"|"lessThanOrEqual"|"equal"|"notEqual"|"between"|"notBetween", value, value2?, format}` — between/notBetween require value2
- `{kind:"text", operator:"contains"|"notContains"|"beginsWith"|"endsWith", text, format}`
- `{kind:"blank", blank:true|false, format}` — true highlights blanks, false non-blanks
- `{kind:"duplicate", unique?, format}` — duplicates by default; unique:true highlights uniques
- `{kind:"top10", rank:10, percent?, bottom?, format}`
- `{kind:"formula", formula:"=B2>100", format}` — starts with =, relative refs anchored at range top-left
- `{kind:"colorScale", minColor:"#63BE7B", midColor?, maxColor:"#F8696B"}` and `{kind:"dataBar", color?}` — no format field

format: `{fillColor?, fontColor?, bold?, italic?}` (at least one property). Highlight colors follow low saturation (light background, dark text): red #FFC7CE/#9C0006, green #C6EFCE/#006100, yellow #FFEB9C/#9C6500.

`{op:"clear_conditional_formats", sheetId}` — clears **all** conditional rules on the sheet, including file ones; confirm with the user first.

## Data validation

`{op:"set_data_validation", sheetId, range, validation}` — by kind:

- `{kind:"list", values:["Yes","No"]}` (≤100 items); `{kind:"listRef", range:"H1:H20"}` (options from a range's values)
- `{kind:"numberBetween", min, max}`; `{kind:"dateBetween", start:"2026-01-01", end:"2026-12-31"}` (ISO dates); `{kind:"checkbox"}`; `{kind:"formula", formula:"=LEN(A1)<=10"}`
- `validation:null` clears validation rules on the range

## Notes

- `{op:"set_note", sheetId, address:"B2", text:"This figure includes tax"}` adds/edits a cell note (yellow sticky, shown on hover); `text:null` deletes it. Saved as Excel legacy comments; read existing notes with read_sheet_features first.

## Pivot tables

- `{op:"add_pivot", ...}` creates a native pivot table; `{op:"refresh_pivot", sheetId}` recomputes all pivots on a sheet. Full usage, limits, growth behaviour and fallback plans live in the `pivot` guide (load_guide).
- read_sheet_features lists each pivot's row/column/value fields, source range and recomputability. Existing pivot layouts are not modifiable; the output region is read-only (direct AI writes are rejected). Summary tables follow the formatting guide's table style rules.

## Defined names

- `{op:"add_defined_name", name:"SalesRegion", ref:"Sheet1!$A$1:$B$10"}` — name starts with a letter/underscore; ref is an A1 reference (absolute $ recommended) or a constant.
- `{op:"delete_defined_name", name}` — deletes the name (formula text is untouched, so formulas referencing it turn into #NAME? — confirm no formulas use it first).