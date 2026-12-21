# Structured table guide (table)

## When to use a structured table

For a regular "header + homogeneous record rows" shape, prefer a Table: automatic banded fill, filter dropdowns, and after saving a native table object in Excel (auto-expansion, structured references).

## Creating a table (add_table)

`{op:"add_table", sheetId, range:"A1:D10", name?, style?, bandedRows?}`

- range needs ≥2 rows (header + ≥1 data row) and must not overlap merged cells, existing tables or a worksheet filter (set_filter) region — conflicts are rejected at save time.
- **First row must be headers**: write headers/data with set_range/set_cell first, then add_table. Headers must be non-empty and mutually unique: empty ones are auto-filled Column1/Column2, duplicates get numeric suffixes, both written back to cells.
- name: starts with a letter/underscore, may contain Chinese, unique in the workbook (shares namespace with defined names). **Naming explicitly is recommended**; default Table1, Table2… (a collision with a file table errors at save).
- style: `TableStyleLight1..21` / `TableStyleMedium1..28` / `TableStyleDark1..11`, default `TableStyleMedium2`. bandedRows: default true.
- After creation, extend structure directly with add_table_row/add_table_column (no save needed). Tables that came with the file cannot be modified — ask the user to save and reopen. Don't merge_cells inside table data or stack set_filter on the header row (the table has its own filter).

```json
[
  { "op": "set_range", "sheetId": "s1", "range": "A1:C1", "values": [["Product", "Quantity", "Amount"]] },
  { "op": "add_table", "sheetId": "s1", "range": "A1:C20", "name": "SalesDetail", "style": "TableStyleMedium2" }
]
```

## Structured references

The engine evaluates Excel structured references for every table listed by read_sheet_features (file tables and tables added this session), same sheet or another:

- `TableName[Column]`, `TableName[[ColA]:[ColB]]`, `TableName[#All]`, `TableName[#Headers]`, `TableName[#Data]`, `TableName[[#This Row],[Column]]` (only inside the table's own rows).
- Table and column names match **case-sensitively** — copy them exactly as read_sheet_features lists them.

Not supported (use plain A1 ranges): `[@Column]` / `TableName[@Column]` shorthand, sheet-qualified table names (`Sheet1!Table[Col]`), `[#Totals]` (a file table's totals row is outside the registered range), and tables without a header row.

## Inserting/deleting rows and columns

> **Precondition**: all four ops only work on **tables created this session via add_table**; file tables are unsupported (error: save and reopen first).

| op | fields | notes |
| --- | --- | --- |
| `add_table_row` | `row?` (1-based in data area; omitted = append), `count?` (1–1000, default 1) | fill new rows with set_range/set_cell after |
| `delete_table_row` | `row` (required, 1-based in data area), `count?` (default 1) | at least 1 data row must remain |
| `add_table_column` | `column?` (1-based; omitted = append right), `columnName` (required, unique), `count?` (default 1) | with count>1 names get suffixes (Notes, Notes2…) |
| `delete_table_column` | `column` (required, 1-based from table's left edge), `count?` (default 1) | at least 1 column must remain |

All include `sheetId` and `tableName`. Example: `{ "op": "add_table_row", "sheetId": "s1", "tableName": "SalesDetail", "row": 3, "count": 2 }`.

### Typical workflow

1. Create/name the table with add_table (**explicit name recommended**).
2. Extend structure with add_table_row/add_table_column, then fill with set_range/set_cell.
3. Remind the user to save (⌘S); after saving, the table ref in the file updates automatically.

## Fallback plan (when a real table doesn't fit)

For irregular data (subtotal rows, merged multi-column headers), simulate the look with a plain range:

```json
[
  { "op": "format_range", "sheetId": "s1", "range": "A1:D1", "format": { "bold": true, "fillColor": "#4472C4", "fontColor": "#FFFFFF" } },
  { "op": "add_conditional_format", "sheetId": "s1", "range": "A2:D100", "rule": { "kind": "formula", "formula": "=MOD(ROW(),2)=0", "format": { "fillColor": "#F2F7FF" } } },
  { "op": "set_filter", "sheetId": "s1", "range": "A1:D100" }
]
```

- Banded fill via a `MOD(ROW(),2)` conditional format (adapts to row insertion/deletion).
- A filter on the first row (`set_filter`) approximates the Table's filter dropdowns.

## Deleting a table (delete_table)

`{op:"delete_table", sheetId, tableName}` — only tables created this session via add_table can be deleted; it converts to a plain range (values and formats kept, Table object/style banding/filter removed). File tables cannot be deleted.