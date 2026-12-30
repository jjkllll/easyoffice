# Recognition and organisation guide (recognition)

Use when working from an image, scan, OCR-converted workbook, screenshot chart, handwriting/drawing, attached file or meeting transcript.

## Cost-aware order
- Prefer the cheap local path first: for an image/PDF with printed text use the 「图片/PDF 转表格」 local OCR workbook; for a meeting recording use 「会议纪要」 local transcription. Call the multimodal LLM only for what local OCR/ASR cannot read reliably (handwriting, charts, merged/complex layouts, drawings) or for organising/analysing the recognised text.
- Do not call analyze_media on an image that is already visible inline in the message (avoid paying for the same image twice).

## Read all source content first
- Images are visible in the message; read them carefully (or use analyze_media when available).
- Long workbooks: call get_workbook_context, then read_range page by page before rewriting.
- Attachments/transcripts: call read_attachment with offset until the total is reached; do not stop at the first chunk.
- Identify the real structure first: headers vs data body vs notes/totals; merged cells, multi-line cells, section rows; for a transcript, speaker turns, timestamps and topic changes.

## Clean and structure
- Rebuild into a rectangular table: one clear, unique header row; one record per row; keep unknown cells empty or `TBD`. Never invent values, people, dates, amounts or conclusions.
- Normalise only obvious formatting: trim stray spaces/OCR junk, unify full-width/half-width where unambiguous, numeric-looking values as numbers, consistent dates/percentages/currency/units. Keep IDs, codes, leading zeros, phone and account numbers as text.
- OCR/ASR fixes: correct only clearly garbled words when the intended text is obvious; otherwise flag the cell as uncertain instead of guessing.
- Charts: write categories as rows (or the model's chosen orientation) and every series as columns; include chart title/units in a header row or note; flag approximate or illegible values.
- Handwriting/drawings: transcribe readable labels and values; put `TBD` for unreadable or ambiguous cells; never infer missing dimensions or quantities.

## Meeting minutes and action items
- Minutes: title, date/time if present, attendees if present, topics/agenda, key discussion, decisions. Keep decisions separate from action items.
- Action items columns: `序号 | 行动项 | 负责人 | 截止时间 | 优先级 | 状态 | 来源片段/时间`. Missing values -> `TBD`; never invent an owner or deadline.
- Ground every decision/action item in the transcript; state when nothing was said about a field.
- Write action items to a new sheet with headers via propose_operations (structure batch: add_sheet first; then content batch: set_range + add_table). Create the minutes document with create_document (type docx, simple HTML: h1/h2/p/ul/table).

## Write and verify
- Prefer a new sheet for extracted/structured output; do not overwrite the source sheet unless asked.
- Structural operations and content operations go in separate batches; after a structural change call get_workbook_context again before writing.
- After writing, read the written range back and verify headers, row count, numbers and blanks; fix before reporting.
- In the final reply summarise what was created and list uncertain cells/items for the user to confirm.