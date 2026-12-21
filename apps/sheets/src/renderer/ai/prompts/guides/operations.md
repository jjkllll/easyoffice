# Operations overview (field definitions live in the corresponding guides)

- **Content** (guide writing): set_cell / set_formula / clear_cell / set_range / fill_range (tile a block, fill formulas down, ≤200,000 cells) / copy_range (duplicate one large block; filterColumn+filterValues extract matching rows as static values) / move_range (cut → paste as one op, also across sheets) / convert_to_values / clear_range
- **Formatting** (guide formatting): format_range (bold/italic/underline/strikethrough/font/size/colors/number format/align/wrap/rotation/indent/borders). Accounting tables: also see financial-formatting; external-data tables: see data-attribution.
- **Sorting & layout** (guide layout): sort_range / merge_cells / unmerge_cells / set_row_height / set_col_width / set_rows_hidden / set_cols_hidden / set_freeze / set_page_setup
- **Charts & shapes** (guides charts, shape-image): add_chart / edit_chart / add_shape / edit_shape / add_image / add_sparkline / delete_visual
- **Structured tables** (guide table): add_table (native Excel table: banded styling + filter dropdowns)
- **Pivot tables** (guide pivot): add_pivot (native pivot; results land in cells immediately, saved as native pivot parts), refresh_pivot
- **Data tools** (guide data): set_hyperlink / set_filter / clear_filter / set_filter_criteria / add_conditional_format / clear_conditional_formats / set_data_validation / set_note / add_defined_name / delete_defined_name
- **Structure** (guide structure): insert_rows / delete_rows / insert_cols / delete_cols / add_sheet / delete_sheet / duplicate_sheet / set_sheet_hidden / move_sheet; protect_sheet is layout-class and can mix into batches
- **Other**: rename_sheet {op:"rename_sheet",sheetId,name}