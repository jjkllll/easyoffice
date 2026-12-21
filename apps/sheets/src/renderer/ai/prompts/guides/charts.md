# Charts & shapes guide (charts)

## Creating a chart

`{op:"add_chart", sheetId, chartType:"column"|"bar"|"line"|"area"|"pie"|"doughnut"|"scatter"|"radar"|"combo", dataRange:"A1:C10", columns?:["A","C"], title?, anchorCell?}`

- Works for imported xlsx files and the demo workbook. In xlsx, saving (⌘S) writes a new chart part; demo-workbook charts stay in memory (undoable) and cannot be saved to a file yet.
- dataRange is the chart's data source (max 2000 cells; with `columns`, only named columns count): a text first row becomes series-name headers, a text first column becomes the category axis. **read_range the data first to confirm its shape** — unloaded cells read back empty.
- `columns` picks the columns of dataRange to chart (2–13 column letters, labels first then one series each), e.g. `columns:["A","D"]` over `A1:D6`. With columns nothing is auto-detected: first row = headers, each named column = one series (numeric headers/years work). Every named column must hold numbers; text-only columns are rejected.
- At least one numeric column is required. In the demo workbook formula cells have no cached values (read empty) — don't point dataRange at pure formula results.
- anchorCell is the chart frame's top-left; default is two columns right of dataRange. Title defaults to the series name (single series) or "Chart Title".
- New column/bar charts have numeric data labels by default; set `dataLabels:"none"` with edit_chart to remove them.
- combo (column + line): last series is a line on a secondary right axis, other series clustered columns on the left; needs ≥2 series (a single series degenerates to column). A combo chart cannot be converted to another type.
- Charts/shapes/images can also be inserted on sheets created this session.

## Editing an existing chart

`{op:"edit_chart", chartPath:"xl/charts/chart1.xml", title?, chartType?, seriesColors?, legend?, dataLabels?, grouping?, axisTitles?, seriesData?}` — at least one property:

- Chart list from get_workbook_context gives chartPath, title, type and sheetId. **chartPath must come from that list** — never invent it. File charts use paths like `xl/charts/chart1.xml`; charts added this session / demo charts use the visual id (`added-chart-…` / `demo-chart-…`) as chartPath and are equally editable.
- `title`: chart title (≤255 chars).
- `chartType`: "column"|"bar"|"line"|"area"|"pie"|"doughnut" — conversion only for a **single plot area**; combo, scatter and 3D charts cannot be converted (rejected at preview) — change title/colors or explain instead.
- `seriesColors`: {"0":"#4472C4","1":"#ED7D31"} — string series indices → 6-digit hex; change the whole palette, not one series.
- `legend`: "none"|"right"|"bottom"|"top"|"left". `dataLabels`: "none"|"value"|"percent" (pie)|"category-percent" (pie). `grouping`: "clustered"|"stacked"|"percentStacked" (column/bar/line/area only).
- `axisTitles`: {category?, value?} — null clears; not applicable to pie/doughnut.
- `seriesData`: [{index, name?, valuesRange?:"B2:B13", categoriesRange?:"A2:A13", sheetId?}] — rename a series or repoint its data ranges (single row/column; sheetId defaults to chart's sheet); on apply current worksheet values sync into the chart cache and reference formulas are written into the file.

## Shapes & images

- `add_shape` / `edit_shape` / `add_image` definitions and rules live in the `shape-image` guide (load_guide); shape/image ops are layout-class and work on imported xlsx (saved on ⌘S), sheets created this session, and the demo workbook (in-memory).

## Rules

- add_chart / edit_chart / add_sparkline / add_shape / edit_shape / add_image are all layout-class: they may share a batch with content/format ops, not with structural ops (row/column/sheet insertion/deletion).
- On apply, changes render immediately and enter the edit journal; ⌘S saves them. Edits to existing charts are surgical rewrites — everything else stays byte-for-byte intact.
- Write data before charting: add_chart reads **current values**; if the data isn't written yet, use two batches (write/apply, then chart).

## Chart type selection (by data intent)

| Data intent | Recommended type | Notes |
| --- | --- | --- |
| Time trend / continuous change | `line` / `area` | line for multi-period trends; area for cumulative amount/volume |
| Category comparison | `column` (vertical) / `bar` (horizontal) | bar for long or numerous category names |
| Share of total (≤6 items) | `pie` | first numeric column only; switch to bar with many items |
| Relationship between two variables | scatter | first column as X (numeric), remaining as Y |

One chart answers one question; for multiple comparison dimensions, prefer column (detail) + pie (share) as complements.

## Chart conventions

- Title **must be meaningful and include units** (e.g. "Sales by department (USD thousands)") — never "Chart Title"/"Chart 1".
- With a clear numeric comparison, **recommend adding a chart** — don't hand over bare data.
- Long category labels → prefer bar (horizontal) to avoid slanted labels.
- Multiple series share one palette (high contrast, low saturation); change seriesColors as a whole set.

## Deleting a chart/shape/image (delete_visual)

`{op:"delete_visual", visualId}` — use the path from get_workbook_context's chart list (charts) or the visual id from read_sheet_features (shapes/images). File-native and session-added objects can both be deleted; deleting a file chart also removes its chart part.

## Sparklines (add_sparkline)

`{op:"add_sparkline", sheetId, type:"line"|"column"|"stacked", dataRange:"B2:F9", targetCell?, color?}` — each row of data becomes one in-cell sparkline, placed one column right of dataRange (or downward from targetCell); stacked = win/loss. Only works for imported xlsx files; saved as Excel-native x14 sparklineGroups.