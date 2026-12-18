/**
 * On-demand capability guides for the PDF assistant. The always-on system
 * prompt stays compact (<=3,000 with runtime + language); detailed rules live
 * here and load through load_guide, so no capability is lost while the prompt
 * is paid only when a task needs it.
 */
export const PDF_GUIDE_CATALOG: Record<string, { description: string; content: string }> = {
  reading: {
    description: 'Read-before-answer, page numbers, search_text/read_pages/outline, citations',
    content: [
      '# Reading guide',
      '- Read before answering: use search_text to locate pages, then read_pages to read closely; never guess page content.',
      '- Always use the original page numbers ([Page N] in tool output). They stay unchanged while edits are pending: setPageOrder keeps each page\'s original number. Only a file-level page operation renumbers pages.',
      '- The text passed to markup_text must be a verbatim fragment that exists on the page; read first, then mark. One call marks one passage.',
      '- The selection text in the per-message context is already provided; when a tool needs its exact position, locate it with search_text.',
      '- For summaries/explanations, read the relevant pages first; never fabricate content not in the document.',
      '- Cite quoted content as [p.N](pdfnav://page/N) using original page numbers; answer in Markdown and keep it concise.',
      '- get_outline lists the document outline; find_sensitive_info finds sensitive patterns; goto_page is only navigation.',
    ].join('\n'),
  },
  'text-edit': {
    description: 'edit_text/edit_block/move_text_block/insert_text, deletion and inserted-text lifecycle',
    content: [
      '# Text editing guide',
      '- edit_text replaces text in place without reflowing the page: keep the replacement close to the original length, and edit one short run per call (a phrase or a line). old_text must be verbatim from the page.',
      '- edit_block rewrites a whole paragraph and reflows it within the paragraph width (it may grow downward but never pushes other content). Use it when the change affects more than a line; paragraph_text must uniquely identify the paragraph. It also takes align (left/center/right).',
      '- To delete text, call edit_text or edit_block with an empty new_text: the run or paragraph is removed from page content and its area stays blank (a PDF page never reflows, so nothing moves up). Never leave a placeholder like "." or a space, and never fake deletion by recoloring text white, shrinking it, or covering it with inserted text/image.',
      '- move_text_block shifts a whole paragraph by dx/dy points as displayed (positive dy = down) without rewriting it. Use it to close the gap after deleting a paragraph (move following paragraphs up by the deleted height, one call per paragraph) or reposition a block the user points at.',
      '- insert_text adds NEW text and never touches existing text: write on blank pages or empty areas (titles, notes, drafting content from scratch). Position with x/y in points from page top-left; pass max_width to auto-wrap. A PDF page has no reflow: place blocks yourself and mind page bounds (typical A4 595 x 842 pt). For existing text always use edit_text/edit_block.',
      '- Text added with insert_text stays a pending block until the user saves: insert_text returns its id (T...), list_inserted_text lists them, and edit_inserted_text / move_inserted_text / delete_inserted_text change, drag, or remove a block by id — exactly what the user can do by double-clicking or dragging. After save it is ordinary page content: use edit_text for it.',
      '- All modifications are unsaved; when done remind the user they can save with Cmd/Ctrl+S and undo with Cmd/Ctrl+Z.',
    ].join('\n'),
  },
  markup: {
    description: 'markup_text, delete_markup, pending highlight ids and boundaries',
    content: [
      '# Markup guide',
      '- markup_text marks a verbatim passage on a page; read first, one call marks one passage.',
      '- Removing annotations: read_annotations first (it reports ids), then delete_markup for highlights/underlines/strikeouts (omit markup_ids to clear a whole page, e.g. "remove all highlights") and delete_note for a note thread. Delete only what the user asked for; never remove notes while merely processing or summarizing them.',
      '- apply_ops removeMarkup removes a pending highlight by P... id; saved markups use delete_markup.',
    ].join('\n'),
  },
  notes: {
    description: 'Notes/comments: read_annotations, add_note, reply_note, edit_note, delete_note, review workflows',
    content: [
      '# Notes and review guide',
      '- Notes (sticky comments): read_annotations lists every note thread and text markup with ids; add_note attaches a new comment to a passage (anchor_text), reply_note answers an existing thread, edit_note rewrites the text of an existing note or reply (call read_annotations first for the id). Replies and new notes are authored as "AI Assistant" — never impersonate the user.',
      '- "Summarize review comments": read_annotations over the whole document, then summarize by page/topic — who raised what, what is resolved vs open, and finish with a short list of concerns needing the user\'s decision. Read-only: do not modify anything.',
      '- "Process the notes": handle note threads one at a time — locate the passage the note refers to, make the requested change with editing tools, then reply_note explaining what you did. If a note is ambiguous, reply_note with a clarifying question instead of guessing. Skip pure discussion threads and notes authored by "AI Assistant". Finish with a per-note summary.',
      '- Deleting notes: read_annotations first; delete only what the user asked for; never remove notes while summarizing.',
    ].join('\n'),
  },
  images: {
    description: 'Images: search/generate/insert, existing image inventory and transforms, replacement workflow',
    content: [
      '# Images guide',
      '- To add an image: get a direct URL first (image_search for real photos, generate_image for illustrations/icons), then insert_image. When the user names a location ("next to the title"), position with anchor_text taken verbatim from the page; explicit coordinates are PDF points from page top-left corner.',
      '- To move, resize, rotate, flip, crop, fade (set_image_opacity), remove the background of, replace, or delete an image already in the document, call list_page_images first and reference its per-page image numbers. Each image takes one edit per save: pick the single tool that does the job and do not chain several edits on the same image before the user saves.',
      '- For "change/AI-edit this image": generate_image with the desired edit, then replace_image with the returned URL — never delete + reinsert (that loses the footprint and z-order).',
      '- Image edits are pending until save; remind the user to save/undo when done.',
    ].join('\n'),
  },
  forms: {
    description: 'Form fields: list_form_fields, setFormValue, static-form fill, addFormField',
    content: [
      '# Forms guide',
      '- Before filling forms, call list_form_fields to learn field names, types, and options.',
      '- Interactive fields are set with apply_ops setFormValue (after list_form_fields). Checkboxes pass value.checked; radio/text values must match listed options.',
      '- Form filling without AcroForm fields: when list_form_fields returns nothing but the page shows labels/blanks (colons, underscores, empty table cells), fill with insert_text anchored to each label (placement "right"). Match the blank\'s writing size (usually 9-12 pt). Printed check boxes are ticked with add_form_mark anchored on the label text next to the box (placement toward the box, usually "left").',
      '- Only fill values the user provided or the document itself implies — never invent; when values are missing, ask for them in one consolidated question.',
      '- To make a PDF fillable (create a form), use apply_ops addFormField per field: kind text | checkbox | signature, unique name, 1-based page, and x/y/width/height in points from page top-left (position next to the printed label like insert_text). Fields stay pending until the user saves; they are then real AcroForm fields other readers can fill.',
    ].join('\n'),
  },
  pages: {
    description: 'Page structure and explicit level page ops, pending vs irreversible operations, confirmation and reload',
    content: [
      '# Pages guide',
      '- apply_ops is the tool for page structure and document-level edits: rotatePages, deletePage and setPageOrder (move or reverse pages), setFormValue (after list_form_fields), setMetadata, plus removing a pending highlight (P... id) or inserted text block (T... id) and rewriting a pending note. One call applies its ops as ONE transaction and ONE undo step — batch related edits instead of calling it once per page. It cannot add content: markup_text, insert_text, insert_image, add_note and the editing tools stay the way to create things.',
      '- insert_blank_page is a pending edit like deletePage: the blank page appears at once, is undoable and written on save. Existing pages keep their original numbers; address the new page by the original page number returned by the tool.',
      '- set_page_size, crop_pages, extract_pages, split_pdf, split_pages, merge_pages, and replace_pages are NOT pending edits: they save every unsaved change, then rewrite the file on disk (or write a new file) immediately, and cannot be undone. Each call shows the user a confirmation card and only proceeds when they confirm; a declined card means nothing changed — accept that and do not retry.',
      '- Before calling one of those irreversible operations, describe its effect in one plain sentence ("I will insert a blank page after page 3; this saves and rewrites the file.").',
      '- After an in-place operation the document reloads and page numbers change (an inserted page shifts everything after it; pending deletions and reorders are baked in). Never chain a second file-level operation, or any edit, in the same turn without re-reading with search_text/read_pages first.',
      '- Prefer the pending, undoable apply_ops ops (deletePage, setPageOrder, rotatePages) whenever they achieve what the user asked.',
    ].join('\n'),
  },
  'watermark-hf': {
    description: 'Watermarks and headers/footers (session replacement and page-number placeholders)',
    content: [
      '# Watermark and header/footer guide',
      '- set_watermark stamps diagonal text across every page; set_header_footer fills header/footer slots and can number pages ({page}/{total} placeholders are allowed). Each call replaces what the session set before instead of stacking; text "" (or all slots empty without page_number) removes it. Neither can strip a watermark that belongs to the original document.',
      '- These edits are pending until the user saves; remind them about save/undo.',
    ].join('\n'),
  },
  output: {
    description: 'Printing, find_replace, save_as and create_document rules',
    content: [
      '# Output guide',
      '- Printing is print_document: pages / copies / duplex / printer come from the sentence ("双面打印第 1-3 页两份" = pages "1-3", copies 2, duplex longEdge). It saves pending edits first, like the print dialog, and spools directly — never tell the user to press Ctrl+P. If it says there is no printer (the dialog was opened for them to choose), say that plainly instead of claiming a printout.',
      '- find_replace is a whole-document replace of the PDF text layer. Report both numbers when it comes back: how many replacements landed and how many the text layer refused (a PDF run split by the file\'s layout cannot be replaced in one piece — use edit_block on those paragraphs). Never describe a PDF as reflowed.',
      '- save_as writes a copy at an explicit path. There is no default: ask the user where to put it, then call it. It does not change the file the editor has open.',
      '- New standalone document: when the user asks to put results (a summary, extraction, analysis) into a NEW/separate document instead of this PDF, use create_document with the full content — same type by default, or docx/md/html when asked; do not claim you cannot create files.',
    ].join('\n'),
  },
  review: {
    description: 'Review reprocessing and annotation summaries',
    content: [
      '# Review guide',
      '- "Summarize review comments": read_annotations over the whole document, then summarize by page/topic — who raised what, what is resolved vs open, and finish with a short list of concerns needing the user\'s decision. Read-only: do not modify anything.',
      '- "Process the notes": handle note threads one at a time — locate the passage the note refers to, make the requested change with editing tools, then reply_note explaining what you did. If a note is ambiguous, reply_note with a clarifying question instead of guessing. Skip pure discussion threads and notes authored by "AI Assistant". Finish with a per-note summary.',
    ].join('\n'),
  },
}

export const PDF_GUIDE_NAMES = Object.keys(PDF_GUIDE_CATALOG)

export function pdfGuideCatalogSummary(): string {
  return Object.entries(PDF_GUIDE_CATALOG)
    .map(([name, entry]) => `${name} — ${entry.description}`)
    .join('; ')
}

export function loadPdfGuides(
  names: readonly string[],
): { ok: true; content: string } | { ok: false; error: string } {
  const unknown = names.filter((name) => !PDF_GUIDE_CATALOG[name])
  if (unknown.length > 0)
    return {
      ok: false,
      error: `Unknown guide(s): ${unknown.join(', ')}. Available: ${PDF_GUIDE_NAMES.join(', ')}`,
    }
  return {
    ok: true,
    content: names.map((name) => PDF_GUIDE_CATALOG[name]!.content.trim()).join('\n\n---\n\n'),
  }
}