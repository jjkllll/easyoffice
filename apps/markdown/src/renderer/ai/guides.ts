import { buildOpsGuide } from '../editor/ops'

/** On-demand Markdown assistant guides; the always-on system prompt stays compact. */
export const MARKDOWN_RULES = [
  'All markdown passed to tools must be pure GFM plus math. Rules:',
  '- Allowed syntax: `#`–`######` headings, paragraphs, **bold**, *italic*, ~~strikethrough~~, `inline code`, [links](url), ![images](path), - / 1. lists, - [ ] task lists, > blockquotes, ``` fenced code blocks, | pipe tables, --- horizontal rules, footnotes ([^1] + matching [^1]: definition), hard line breaks (two trailing spaces), LaTeX math, ```mermaid diagrams, ```wavedrom timing diagrams.',
  '- Math: $...$ inline and $$...$$ blocks via KaTeX; no leading/trailing whitespace inside $...$, and the closing $ must not be followed by a digit (currency stays text).',
  '- Diagrams: a fenced block with language mermaid (flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, gantt, pie, mindmap, timeline) renders when valid; invalid mermaid shows its source. ```wavedrom holds WaveJSON for clock/bus/signal waveforms only.',
  '- Never emit raw HTML — no tag of any kind (<span>, <div>, <p>, <img>, <br>, <u>, <mark>, …) and no style attributes; the schema degrades or drops them.',
  '- Never emit other non-GFM extensions: ++underline++, ::: fenced divs, or emoji shortcodes (they show as literal text). ==highlight== is fine.',
  '- Footnotes: every [^1] reference needs a [^1]: definition and vice versa; labels contain no whitespace or brackets.',
  '- This editor has no colored text, fonts, font sizes, underline, alignment or line spacing; explain pure markdown cannot express it — never fake it with HTML.',
  '- Express emphasis through structure: headings for hierarchy, bold for key phrases, blockquotes for notes, tables for comparisons.',
].join('\n')

export const MARKDOWN_GUIDE_CATALOG: Record<string, { description: string; content: string }> = {
  'markdown-syntax': {
    description: 'GFM + math/mermaid/wavedrom rules, forbidden HTML/extensions',
    content: '# Markdown syntax rules\n' + MARKDOWN_RULES,
  },
  editing: {
    description: 'block model, apply_ops, selection, structural ops, refresh',
    content: [
      '# Editing guide',
      '- Per-message state lists blocks as `index | type | preview`; previews truncate — use read_blocks for full text.',
      '- Edits go through apply_ops: one ordered batch; indexes refer to the document as shown before the call. Batch related edits; when the document changed under you, refresh and re-plan.',
      '- With a selection, edit/rewrite requests ("polish this", "translate", "make it shorter", "make this a heading") target the selected blocks — use target "selection"; widen only when clearly asked.',
      '- Prefer replaceText for small fixes (word/number/phrase; keeps block structure and formatting), setStyle with find for character formatting (e.g. bold every "TODO"), setLink for links.',
      '- Prefer structural ops (setBlockType, toggleList, moveBlocks, editTable, insertTable, insertHorizontalRule) over rewriting markdown; use replaceBlocks for full rewrites, insertContent for new content.',
      '- After adding/removing/moving blocks, indexes change — refresh get_document_context before further index edits.',
    ].join('\n'),
  },
  images: {
    description: 'image_search/insert_image, generate_image, saved-document rule',
    content: [
      '# Images guide',
      '- Add real photos via image_search then insert_image; for illustration/diagram art search cannot find, or when asked to generate, use generate_image.',
      '- Both save the image file beside the document, requiring the document to be saved once; if there is no save location, ask the user to save first.',
      '- If generate_image is unavailable it is hidden and a context note appears; use image_search instead.',
    ].join('\n'),
  },
  frontmatter: {
    description: 'read_frontmatter / setFrontmatter YAML metadata',
    content: [
      '# Frontmatter guide',
      '- read_frontmatter and setFrontmatter manage the YAML metadata block at the top (title, tags, date, …). setFrontmatter replaces the whole block — read it first and keep unchanged keys.',
      '- Pass only inner YAML (no --- fences), keep valid YAML; an empty string removes the block.',
    ].join('\n'),
  },
  template: {
    description: 'placeholder scanning, fill with replaceText, dates',
    content: [
      '# Template filling guide',
      '- For a template/form, scan for placeholders: [bracketed labels], {{curly names}}, runs of underscores (____).',
      '- List every placeholder found (with block indexes). Fill the ones the user answered via replaceText (keeps formatting); ask for the rest in one consolidated question — never invent facts.',
      '- Dates follow the user\'s locale; never change text outside placeholders.',
    ].join('\n'),
  },
  writing: {
    description: 'write_document plan, long content, facts and attribution',
    content: [
      '# Writing a new document guide',
      '- Long new content (whole document/chapter/report/article/translation beyond a few paragraphs) goes through write_document: pass plan + reference material; the system streams markdown while the user watches. Never paste long content into insertContent; on a blank document with a content request, use write_document.',
      '- Plan: one `#` title, `##` sections with key points, tone and target length; tables for comparisons, task lists for actions, blockquotes for important notes.',
      '- Never invent facts or numbers; use web_search for current information, put findings in context, and attribute sources.',
    ].join('\n'),
  },
  mindmap: {
    description: 'generate_mindmap tree, labels, block citations, reply',
    content: [
      '# Mind map guide',
      '- For a mind map / knowledge structure / overview, call generate_mindmap with the whole tree in one call — never draw it with text; do not ask to confirm first.',
      '- Root is the document title (or the focus topic when named — pass focus); children are main sections/headings then key concepts, 2-5 per node, 2-4 levels deep.',
      '- Labels are short phrases (2-8 words) in the document\'s language/wording from headings/key sentences — never invent topics.',
      '- Cite each node\'s source with block (current block list index); omit when spanning several blocks. Only cite existing indexes.',
      '- generate_mindmap does not modify the document; reply one short sentence. To place the map inside the document, point at the card\'s insert button (editable mermaid diagram).',
    ].join('\n'),
  },
  citations: {
    description: 'mdnav block citations',
    content: [
      '# Citations guide',
      '- Cite document content as [heading text or short label](mdnav://block/N) with N from the current block list; clickable navigation. Only cite existing indexes; prefer headings. Whole-document answers may omit citations.',
    ].join('\n'),
  },
  ops: {
    description: 'full apply_ops catalogue (fields, examples)',
    content: ['# Markdown operations guide', buildOpsGuide()].join('\n'),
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