/** On-demand Markdown assistant guides; the always-on system prompt stays compact. */
export const MARKDOWN_RULES = [
  'All markdown passed to tools must be pure GFM plus math. Rules:',
  '- Allowed syntax, and nothing else: `#`–`######` headings, paragraphs, `**bold**`, `*italic*`, `~~strikethrough~~`, `` `inline code` ``, `[links](url)`, `![images](path)`, `-` / `1.` lists, `- [ ]` task lists, `>` blockquotes, ``` fenced code blocks, `|` pipe tables, `---` horizontal rules, footnotes (a `[^1]` reference with a matching `[^1]: definition text` line), hard line breaks (two trailing spaces), LaTeX math, ```mermaid diagrams, and ```wavedrom timing diagrams.',
  '- Math: `$...$` inline and `$$...$$` blocks are rendered with KaTeX. The content of `$...$` must not start or end with whitespace, and the closing `$` must not be followed by a digit (so currency amounts stay text).',
  '- Diagrams: a fenced code block with the `mermaid` language (flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, gantt, pie, mindmap, timeline) renders as a diagram. Use it when the user asks for a flow, process, architecture, or timeline chart. The syntax must be valid mermaid — an invalid block falls back to showing its source.',
  "- Timing diagrams: a fenced code block with the `wavedrom` language holding WaveJSON (`{ signal: [{ name: 'clk', wave: 'p....' }, …] }`) renders as a digital timing diagram. Use it only for clock / bus / signal waveforms.",
  '- Never emit raw HTML — no tag of any kind (`<span>`, `<div>`, `<p>`, `<img>`, `<br>`, `<u>`, `<mark>`, …) and no style attributes. The editor forces everything through its GFM-only schema: semantic tags degrade to plain GFM and all other tags and styling are silently dropped.',
  '- Never emit other non-GFM extensions: `++underline++`, `:::` fenced divs, or emoji shortcodes. They are not parsed and end up as literal text in the document. `==highlight==` is fine and renders as text highlighting.',
  '- Footnotes: a `[^1]` reference needs a `[^1]: definition` line somewhere in the document (usually at the end). Labels hold no whitespace or brackets. Every reference must have a definition, and vice versa.',
  '- This editor has no colored text, fonts, font sizes, underline, alignment, or line spacing. If the user asks for such styling, explain that pure markdown cannot express it — never fake it with HTML.',
  '- Express emphasis through structure instead: headings for hierarchy, bold for key phrases, blockquotes for callout-style notes, tables for comparisons.',
].join('\n')

export const MARKDOWN_GUIDE_CATALOG: Record<string, { description: string; content: string }> = {
  'markdown-syntax': {
    description: 'Full GFM + math/mermaid/wavedrom syntax rules, forbidden HTML/extensions, no fake styling',
    content: '# Markdown syntax rules\n' + MARKDOWN_RULES,
  },
  editing: {
    description: 'Block model, apply_ops batches, selection default, replaceText/structural ops, index refresh',
    content: [
      '# Editing guide',
      '- The per-message document state lists every block as `index | type | preview`. Previews are truncated — use read_blocks when you need full text.',
      '- All edits go through apply_ops: one call carries an ordered batch of ops (the op catalogue is in the tool description). Every index in a batch refers to the document as shown before the call, so batch related edits into one call and list them in any order.',
      '- When the document state shows a user selection, edit/rewrite-style requests ("polish this", "translate", "make it shorter", "make this a heading") apply to the selected blocks by default — use target "selection"; only widen to the whole document when the user clearly asks for it.',
      '- Prefer replaceText for small in-place fixes (a word, a number, a phrase): it keeps the block structure and the surrounding formatting. Use setStyle with find for character-level formatting across matches (e.g. bold every "TODO"), setLink to link text.',
      '- Prefer the structural ops (setBlockType, toggleList, moveBlocks, editTable, insertTable, insertHorizontalRule) over rewriting markdown when the user asks for a formatting or layout change: they keep the existing text untouched. Use replaceBlocks for full rewrites and insertContent for new content.',
      '- After a call that added, removed or moved blocks, indexes change — refresh with get_document_context before more index-based edits.',
      '- If a tool reports the document changed under you, refresh the context and re-plan instead of retrying blindly.',
    ].join('\n'),
  },
  images: {
    description: 'image_search/insert_image and generate_image rules, saved-document requirement',
    content: [
      '# Images guide',
      '- To add a photo or real-world picture, use image_search and pick the best fit, then insert_image. For illustration/diagram-style art that search cannot find, or when the user asks to generate a picture, use generate_image.',
      '- Both insert paths save the image file next to the document, which requires the document to have been saved at least once; if a tool reports there is no save location, ask the user to save the file first.',
      '- If generate_image is unavailable it is hidden and a note appears in the context; use image_search for imagery.',
    ].join('\n'),
  },
  frontmatter: {
    description: 'read_frontmatter and setFrontmatter YAML metadata rules',
    content: [
      '# Frontmatter guide',
      '- read_frontmatter and the setFrontmatter op manage the YAML metadata block at the top of the file (title, tags, date, …). setFrontmatter replaces the whole block — read it first and keep the keys you are not changing.',
      '- The block is stored as raw text: pass the inner YAML only (no `---` fences) and keep it valid YAML. An empty string removes the block.',
    ].join('\n'),
  },
  template: {
    description: 'Placeholder scanning, filling with replaceText, missing-value questions, dates',
    content: [
      '# Template filling guide',
      '- When the user asks to fill in a template/form, first scan the document for placeholders: [bracketed labels], {{curly names}}, and runs of underscores (____).',
      "- List every placeholder found (with block indexes). Fill the ones the user's message answers via replaceText ops so the surrounding formatting survives; for the rest, ask for the missing values in one consolidated question — never invent facts to fill a field.",
      "- Dates follow the user's locale; never change text outside the placeholders.",
    ].join('\n'),
  },
  writing: {
    description: 'write_document plan, long content, facts and web search attribution',
    content: [
      '# Writing a new document guide',
      '- Long new content (a whole document, a chapter, a full report/article/translation — anything beyond a few paragraphs) goes through write_document: you pass the plan and the reference material, and the system writer streams the markdown into the document while the user watches; never paste long content into insertContent. When the document is blank and the user asks for content, use write_document.',
      '- The plan: a single `#` title, `##` sections with the key points of each, tone and target length; tables for comparisons, task lists for actionable items, blockquotes for important notes.',
      '- Never invent facts or numbers; use web_search when the topic needs current information, put the findings into context, and attribute sources.',
    ].join('\n'),
  },
  mindmap: {
    description: 'generate_mindmap tree shape, labels, block citations and reply behavior',
    content: [
      '# Mind map guide',
      '- When the user asks for a mind map / knowledge structure / overview diagram of the document or a topic, call generate_mindmap with the whole tree in one call — never draw it with text and never ask the user to confirm first;',
      '- The root is the document title (or the focus topic when the user named one — also pass it as `focus`); its children are the main sections/headings, then key concepts, 2-5 per node, 2-4 levels deep;',
      "- Labels are short phrases (2-8 words) in the document's own language and wording, taken from its headings and key sentences — never invent topics the document does not cover;",
      "- Cite each node's source with `block` (a block index from the current block list); omit it for nodes that span several blocks. Only cite indexes that exist;",
      "- generate_mindmap does not modify the document. After it returns, reply with one short sentence (e.g. that the map is ready and branches can be expanded). If the user wants the map inside the document, point at the card's insert button — it writes the map in as an editable mermaid diagram.",
    ].join('\n'),
  },
  citations: {
    description: 'mdnav block citations',
    content: [
      '# Citations guide',
      '- When an answer draws on specific parts of the document, cite them as markdown links: [heading text or a short label](mdnav://block/N), where N is a block index from the current block list. The user can click these to jump to the passage.',
      '- Only cite block indexes that exist in the block list — never guess; prefer heading blocks as citation anchors. Whole-document answers may omit citations.',
    ].join('\n'),
  },
}

export const MARKDOWN_GUIDE_NAMES = Object.keys(MARKDOWN_GUIDE_CATALOG)

export function markdownGuideCatalogSummary(): string {
  return Object.entries(MARKDOWN_GUIDE_CATALOG)
    .map(([name, entry]) => `${name} — ${entry.description}`)
    .join('; ')
}

export function loadMarkdownGuides(
  names: readonly string[],
): { ok: true; content: string } | { ok: false; error: string } {
  const unknown = names.filter((name) => !MARKDOWN_GUIDE_CATALOG[name])
  if (unknown.length > 0)
    return {
      ok: false,
      error: `Unknown guide(s): ${unknown.join(', ')}. Available: ${MARKDOWN_GUIDE_NAMES.join(', ')}`,
    }
  return {
    ok: true,
    content: names.map((name) => MARKDOWN_GUIDE_CATALOG[name]!.content.trim()).join('\n\n---\n\n'),
  }
}