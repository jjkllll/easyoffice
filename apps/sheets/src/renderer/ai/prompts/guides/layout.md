# Sorting & layout guide (layout)

## Sorting

`{op:"sort_range", sheetId, range:"A1:C10", byColumn:"B", order:"asc"|"desc", hasHeader?:true}`

- Stable sort by **current values**: numbers < text < booleans; blanks always last regardless of direction; string comparison is number-aware (item2 < item10).
- byColumn must fall inside range; hasHeader:true excludes the first row.
- Ranges ≤2000 cells expand to per-cell preview changes (with concurrency protection); load the range first (read_range loads it). Larger ranges (≤200,000 cells) apply as one range-level op with no per-cell preview; the executor loads each region itself.
- Only values move; formatting stays at its position (unlike Excel). Moved values take on the format of the row they land in.
- **A range containing formulas is rejected outright** — moving formula text would change relative references. Explain this (suggest converting to values first); do not work around it.
- Sort the whole table together: range must cover all related columns — single-column sorting tears rows apart.

## Merging

- `{op:"merge_cells", sheetId, range:"A1:C1"}` — rejected if overlapping an existing merged region; needs ≥2 cells. `{op:"unmerge_cells", sheetId, range}` clears merges intersecting the range.
- Mainly for title rows/category headers; avoid merging in data regions (breaks sorting/formula filling). For title-like content prefer merge + center + fill color over scattered standalone cells.

## Row height & column width

- `{op:"set_row_height", sheetId, row:2, count?:1, heightPoints:24}` — height in points (2–409).
- `{op:"set_col_width", sheetId, column:"B", count?:1, widthPx:120}` — width in pixels (10–2000).
- Give report title rows extra height (24–28pt); size data columns so content doesn't overflow; keep similar columns the same width.

## Hiding rows/columns

- `{op:"set_rows_hidden", sheetId, row:5, count?:1, hidden:true|false}` — row 1-based; hidden:false unhides. `{op:"set_cols_hidden", sheetId, column:"C", count?:1, hidden:true|false}`.
- Hiding doesn't delete data; formula references are unaffected — good for helper columns. Use delete_rows/delete_cols to remove data (mind the batching discipline).

## Freeze panes

`{op:"set_freeze", sheetId, rows:1, columns:0}` — freezes top rows and left columns; `rows:0, columns:0` unfreezes. Applies to the canvas immediately and saves into the file. Typical: freeze header with `rows:1`.

## Page setup (printing)

`{op:"set_page_setup", sheetId, orientation?, paperSize?, scale?, fitToWidth?, fitToHeight?, margins?, printGridlines?, printHeadings?, printArea?, printTitles?, header?, footer?, rowBreaks?, colBreaks?}` — ≥1 property, imported xlsx only, written on save:

- orientation: "portrait"|"landscape"; paperSize: OOXML code (1=Letter, 8=A3, 9=A4, 11=A5)
- scale: 10–400(%) and **mutually exclusive** with fitToWidth/fitToHeight (fit = N pages wide/tall, 0=automatic)
- margins: "normal"|"wide"|"narrow"; printGridlines/printHeadings: print gridlines/row-column headings
- printArea: "A1:H40", null clears; printTitles: "1:1" repeats rows at the top of every page, null clears
- header/footer: {left?, center?, right?} printed text; Excel codes work (&P page, &N pages, &D date, &F file name, &A sheet name); null clears
- rowBreaks/colBreaks: 1-based row/column numbers after which a new page starts; the list replaces manual breaks, [] clears
- Settings are written into the file only (used at printing); the canvas does not show pagination.