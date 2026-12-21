# Formatting guide (formatting)

## Operation definition

`{op:"format_range", sheetId, range:"A1:C1", format:{…}}` — format needs at least one field; **null clears that property**:

- `bold`/`italic`/`underline`/`strikethrough`: boolean or null
- `fontFamily`: font name (e.g. "Calibri", "微软雅黑") or null; `fontSize`: points 1–409 or null; `fontColor`/`fillColor`: "#RRGGBB" or null
- `numberFormat`: Excel format string (e.g. "0.00%", "#,##0.00", "yyyy-mm-dd") or null (restores General)
- `horizontalAlign`: "left"|"center"|"right"; `verticalAlign`: "top"|"center"|"bottom" (or null)
- `wrapText`: boolean or null; `textRotation`: -90..90 (positive = counterclockwise) or "vertical" or null
- `indent`: 0–250 (0 clears), screen left padding and written to the file
- `border`: {type:"all"|"top"|"bottom"|"left"|"right"|"none", color?:"#RRGGBB"} — **per-cell edge** semantics; "none" clears all borders

One operation per range (range-level, up to 200,000 cells — formatting a whole column is fine). To reuse formatting, read_formats first.

## Number formats

- Percentages: `0.0%`/`0.00%`; share columns (summing to 100%) at least `0.000%`. Large numbers: `#,##0`, consistent decimals per column. Dates: `yyyy-mm-dd`.
- **Lock currency locale** (never bare `$#,##0.00` — Chinese-locale Excel remaps bare `$` to `¥`): USD `[$$-409]#,##0.00` / `[$$-409]#,##0`; CNY `[$¥-804]#,##0.00`; EUR `[$€-x-euro2]#,##0.00`; GBP `[$£-809]#,##0.00`. At thousand/million scale use 0 decimals and note the unit in the header ("Amount (thousands)").
- **Negatives and zeros (mandatory for financial tables)**: negatives in red parentheses `[$$-409]#,##0;[Red]([$$-409]#,##0)`; zero as a dash `[$$-409]#,##0;[Red]([$$-409]#,##0);"-"`. Three-section semantics: `positive;negative;zero`; plain-number version `#,##0;[Red](#,##0);"-"`. Full accounting spec (hierarchy, totals, GAAP order, palette) is in the `financial-formatting` guide.

## Table style rules (when the user has no explicit styling requirements)

- **Headers are mandatory**: no bare matrix of numbers; column headers required, cross-tabs also need row headers. Headers bold + light fill (e.g. #F2F2F2 or #D6E4F0).
- **Alignment**: numbers right, text left, dates centered/left; strictly consistent within a column and table.
- **Restrained font sizes**: one body size; section titles at most one step larger; never mix multiple sizes in one table body.
- **Total/subtotal rows**: bold or a light fill; don't over-decorate.
- **Color accessibility**: high contrast text/background; avoid harsh high-saturation palettes except for key values.
- **Financial model conventions**: hard-coded inputs blue #0000FF, formula calculations black, cross-sheet references green #008000.
- **Styling failures never block**: if a format op is rejected, prioritize correct data; do not retry styling repeatedly.