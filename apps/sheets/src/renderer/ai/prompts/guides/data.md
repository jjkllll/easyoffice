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

## Table queries (query_table)

`query_table` is the deterministic local analysis tool for multi-condition filters, group-by sums/counts, Top-N rankings and percentiles without reading or changing cells. Prefer it over writing formula helper cells for analysis questions.

- `range` is a rectangular table in A1 notation; the first row is headers by default (`headerRow:false` treats columns as letters A/B/C…).
- `filters`: AND list of `{column, op, value}`; ops eq, ne, gt, gte, lt, lte, contains, notContains, startsWith, endsWith, in (with `values`), between (with `value` + `value2`), empty, notEmpty, regex. Text ops are case-insensitive unless `caseSensitive:true`.
- `groupBy`: up to 6 header names or column letters; omit for one overall result row.
- `metrics`: `{op, column?, as?}` with op count, countNonEmpty, countDistinct, sum, avg, min, max, median, p50, p90, p95, stddev. `count` needs no column; all other ops need one. Default metric is count. Numeric ops coerce numeric text and ignore non-numeric cells; stddev is sample standard deviation.
- `sort`: `[{key, dir}]` where key is a group header or a metric alias (default alias is e.g. `sum(Amount)`, `count(*)`). Limit is 1–200 rows, default 50.
- Hidden rows (manual hide or AutoFilter) are skipped by default, matching the status bar; pass `includeHiddenRows:true` only when the user explicitly wants hidden rows counted. Rows added this session and sheets added this session are supported; after structural row/column changes on an imported sheet, save first or use read_range.
- Each result reports source/matched/grouped/returned rows, hidden/blank skipped rows, withheld cells and exclusions. Never present skipped rows as part of the total. For percentages, compute from the returned sum/count columns only when the denominator is present; do not estimate.
- Formula results are read through the same cached/computed-value path as read_range. Do not use query_table for chart/format settings; use read_sheet_features and the relevant operation guides.
- Example: `{range:"A1:F5000", filters:[{column:"Region",op:"eq",value:"East"},{column:"Amount",op:"gte",value:100}], groupBy:["Product"], metrics:[{op:"sum",column:"Amount",as:"Sales"},{op:"count",as:"Orders"},{op:"avg",column:"Amount",as:"AvgSale"}], sort:[{key:"Sales",dir:"desc"}], limit:20}`.

## SQL queries (query_sql)

`query_sql` runs one read-only SQL statement on an in-memory DuckDB WASM engine over workbook ranges. It is bundled with the app: no database server/install, no external files or network access. Use it when `query_table` cannot express the analysis: joins across sheets, CTEs, self-joins, window functions (running totals, `RANK`/`ROW_NUMBER`, `LAG`/`LEAD`), pivot/unpivot, compound CASE aggregates, or SQL statistics such as `median`/`quantile_cont`/`stddev`.

- Register the primary range with `range` (table name `data`) and/or named tables in `tables:[{name, range, sheetId?, headerRow?, includeHiddenRows?}]` (up to 6 additional tables). Every range includes its header row by default; headers become SQL column names. Blank headers become `col_N`, duplicates get a `_2` suffix — the tool output lists the final names and types, so use those exact names in SQL. Quote names with spaces/special characters using double quotes.
- Only a single `SELECT` / `WITH` / `DESCRIBE` / `SUMMARIZE` / `EXPLAIN` / `SHOW` statement is allowed. Writes (`INSERT`/`UPDATE`/`DELETE`/`CREATE`/`DROP`/`ALTER`), `COPY`, `ATTACH`, `PRAGMA`, `CALL`, `INSTALL`/`LOAD`, `READ_*` file functions, extension/network functions and multiple statements are rejected. The in-memory database is discarded after each query.
- Hidden/filtered-out rows are skipped by default (`includeHiddenRows:true` includes them); blank rows are skipped; withheld cells become SQL NULL and are reported. Combined source ranges are capped at 300,000 cells; returned rows are capped at 200 (default 50) — aggregate or add `LIMIT` in SQL and check the truncation note.
- Examples:
  - Join sales with targets: `{sql:"SELECT d.Region, SUM(d.Sales) AS Sales, t.Target FROM data d JOIN targets t ON d.Region = t.Region GROUP BY d.Region, t.Target ORDER BY Sales DESC", range:"A1:G121", tables:[{name:"targets",range:"A1:B5",sheetId:"targets-sheet-id"}]}`.
  - Window ranking by region: `SELECT Region, Product, Sales, RANK() OVER (PARTITION BY Region ORDER BY Sales DESC) AS rn FROM data`.
  - Running total by month: `SELECT Month, Region, SUM(Sales) OVER (PARTITION BY Region ORDER BY Month) AS running FROM data ORDER BY Region, Month`.
  - SQL statistics: `SELECT Region, median(Sales) AS med, quantile_cont(Sales, 0.9) AS p90, stddev_samp(Sales) AS sd FROM data GROUP BY Region`.
- SQL is for answers/analysis tables; write results into the workbook with `propose_operations` (values/formulas) after reading them, not with SQL DML. Never invent column names: the query error/output reports registered columns, so correct the statement and retry once.

## Analysis scripts (run_analysis_script)

`run_analysis_script` executes a local JavaScript function body in an isolated Web Worker over the same table inputs as `query_sql`. Use it for custom calculations that SQL cannot express cleanly: regressions, correlation matrices, forecasting, cohort/retention logic, custom joins/cleaning, ranking with domain rules or generating a bounded summary grid.

- Input: `{script, range?, sheetId?, headerRow?, includeHiddenRows?, tables?, limit?}`. The primary range is available as `tables.data`; extra named tables from `tables[]` appear as `tables[name]`. Each table is `{columns: string[], rows: any[][]}` with rows in column order. Headers are normalized exactly like `query_sql` (blank → col_N, duplicate → _2); reference values by column index or `columns.indexOf('Name')`.
- Script is the body of an async function and must return one of: `{columns, rows}`, an array of row objects, an array of row arrays, or a scalar. Prefer `{columns, rows}` so the result header is explicit. Example:
  - `{range:"A1:F8", script:"const {columns, rows} = tables.data; const r = columns.indexOf('Region'); const s = columns.indexOf('Sales'); const out = {}; for (const row of rows) { if (typeof row[s] === 'number' && row[s] >= 100) out[row[r]] = (out[row[r]] ?? 0) + row[s]; } return {columns:['Region','total'], rows:Object.entries(out).sort((a,b)=>b[1]-a[1])};"}`.
- The worker has no DOM, no Node `require`/`process`, no filesystem APIs and cannot load scripts; execution is terminated after 10 seconds. Combined source ranges are capped at 300,000 cells; returned rows are capped at 200 (default 50) — return only a bounded result, not the full data, and report truncation if shown.
- Hidden/AutoFilter rows are skipped by default, blank rows skipped, withheld cells become `null`; the output reports skipped/withheld counts. A script cannot write the workbook: read the returned result, then write values/formulas through `propose_operations`.
- Prefer `query_sql` for anything SQL can express (joins/window/aggregates are faster and less error-prone); use scripts only for genuinely custom logic. Scripts are deterministic calculations, not a way to bypass data checks or invent missing values.

### Writing results back to the workbook

All four analysis tools (`query_table`, `query_sql`, `run_analysis_script`, `run_python_analysis`) accept an optional `output: {sheetName?, cell?, createSheet?}`. When present, after computing the bounded result table the tool writes a header row plus data rows as static values into that worksheet through the same validated plan/apply path as `propose_operations`; the tool output reports the write result and the sheet name/cell.

- Defaults: `sheetName:"Analysis"`, `cell:"A1"`, `createSheet:true`. Missing sheets are created with enough rows/columns; existing sheets are reused. Sheet names must be valid (≤31 chars, no `[]:*?/\\`).
- Creating a **new** target sheet briefly activates it; the tool restores the sheet that was active before the write, so later calls that omit `sheetId` still read the original data sheet (pass `sheetId` explicitly when you mean another sheet).
- Values are written as static cells (text starting with "=" stays literal text, never a formula). A result above the 2,000 expanded-cell DSL batch cap is written automatically in multiple batches, up to 200,000 cells in total; each value batch is a separate undo step, style is applied in the last value batch, and a new sheet adds one more step for the sheet itself. Create-chart is one further step. Writing into a cell withheld from you is refused, as with propose_operations.
- `output.chart` optionally adds a chart from the **already-written** result table (layout operation after the values batch): `{type:"column"|"bar"|"line"|"area"|"pie"|"doughnut"|"scatter"|"radar"|"combo", title?, anchorCell?, columns?}`. Default columns are the first category column plus the first numeric series column; pass 2–13 column letters inside the result table to choose categories/series. The result needs at least one data row and a numeric series (numbers or numeric text). Invalid chart settings are rejected before anything is written. Give a meaningful title with units. The chart batch is another undo step.
- `output.style` optionally formats the summary table in the same batch as `set_range`: `{headerBold?, headerFillColor?, numberFormat?, freezeHeader?, autoWidth?}` defaults to bold header, `#D6E4F0` fill, right-aligned numeric columns and content-sized columns; pass `numberFormat` (e.g. `#,##0.00`, `0.0%`, `yyyy-mm-dd`) when a column has a known unit and `freezeHeader:true` for long tables. Invalid colour strings fail the write so correct them.
- You can write first and then add charts/styles with the normal operation guides; cite the summary cells in the answer. If write-back fails the tool reports an error; read the error and retry with a valid sheet name/cell or omit `output` to just answer in text.

## Python analysis (run_python_analysis)

`run_python_analysis` runs a Python/pandas function body locally in an isolated Web Worker using the bundled Pyodide WASM runtime (no Python installation, no network/package loading). Use it when pandas is the clearest fit: `groupby`, `merge`, `pivot_table`, rolling/time-series, regression/correlation, statistical modeling, cohort analysis or custom cleaning.

- Input: same `range / sheetId / headerRow / includeHiddenRows / tables / limit` as the other analysis tools. The script receives globals `tables` (`{name: {columns, rows}}`), `frames` (`{name: pandas.DataFrame}`) and `pd` (pandas). Write a function body with `return` (the body is wrapped in a function). You may also use `import numpy as np` or other bundled pure-Python modules inside the body.
- Return one of: `{columns, rows}`, a pandas DataFrame (converted automatically), an array of rows/objects, or a scalar. Convert numpy scalars via `.item()` or rely on the wrapper's conversion; NaN/Inf become null. Example:
  - `{range:"A1:G121", script:"df = frames['data']\nout = (df[df['Sales'] >= 100].groupby('Region', as_index=False)['Sales'].sum().sort_values('Sales', ascending=False))\nreturn {'columns':['Region','total'], 'rows': out.values.tolist()}"}`.
- Headers and rows follow the same normalization/visibility rules: blank headers become col_N, duplicate headers get _2, hidden/AutoFilter rows skipped by default, blank rows skipped, withheld cells null; combined inputs ≤300,000 cells, returned rows ≤200 (default 50).
- The worker has no DOM, no Node `require`/`process`, no filesystem/network access and no workbook write access. Execution is terminated after 60 seconds including Pyodide/pandas startup. Scripts must be bounded and deterministic; they cannot write the workbook — read results then use `propose_operations`.
- Prefer `query_table`/`query_sql` for straightforward statistics; Python startup is slower (several seconds) and should be used only when its richer libraries are actually needed.

## Defined names

- `{op:"add_defined_name", name:"SalesRegion", ref:"Sheet1!$A$1:$B$10"}` — name starts with a letter/underscore; ref is an A1 reference (absolute $ recommended) or a constant.
- `{op:"delete_defined_name", name}` — deletes the name (formula text is untouched, so formulas referencing it turn into #NAME? — confirm no formulas use it first).
