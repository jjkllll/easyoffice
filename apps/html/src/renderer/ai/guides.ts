/** On-demand HTML assistant guides; the always-on system prompt stays compact. */
export const HTML_GUIDE_CATALOG: Record<string, { description: string; content: string }> = {
  editing: {
    description: 'read-before-write, sid/apply_ops/str_replace, batches, preserve markup',
    content: [
      '# Editing guide',
      '- Read before you write: per-message state lists elements as `line-range sid tag "preview"`; use read_source (by sid or lines) for exact markup.',
      '- Edit with apply_ops: address single elements by sid (replace_element, set_text, set_inner_html, set_attr, set_style, insert_html, remove, move); str_replace for scattered text, CSS in <style>, or JS. For repeated markup use a sid or sid-scoped str_replace.',
      '- Batch related changes in one apply_ops call; atomic: if one op fails nothing is applied — fix and resend the whole batch.',
      '- str_replace `old` must match exactly once. Include enough surrounding markup to be unique; never guess unread text.',
      '- Never re-indent, reorder attributes or touch unrelated markup. Keep existing classes/CSS variables/fonts; add rules to the existing <style> block rather than inline styles unless asked.',
      '- Do not add external scripts or CDNs unless the user asks.',
      '- If a tool reports the document changed under you, re-read and re-plan instead of retrying blindly.',
    ].join('\n'),
  },
  design: {
    description: 'design system, brief variables, layout variety, data, responsive, images',
    content: [
      '# Design guide (creating or restyling)',
      '- Design the page, not typeset a document: clear hero, deliberate hierarchy, one accent system, consistent radius/spacing/shadow tokens, whitespace grouping content.',
      '- Every color, font, radius, spacing and shadow references a --brief-* variable; never hardcode a second palette or third font.',
      '- Backgrounds follow the mood: dark/saturated/textured pages are legitimate when the tone calls; light neutral is a fallback, not a default. Keep text contrast.',
      '- Vary section layouts (see plan_page layout vocabulary); adjacent sections should not repeat the same pattern. Cards are surfaces (--brief-surface, --brief-radius, --brief-shadow), not bordered boxes by default.',
      '- Real data: charts as inline <svg> with width/height, tables as real <table>; never invent facts/numbers; attribute web_search sources.',
      '- Responsive: grid/flex with min()/clamp() widths, no fixed pixel page width, images with width/height and max-width: 100%.',
      '- Never crop user-supplied images (logo/screenshot/product/chart): size the container (height auto/aspect-ratio) or use object-fit: contain; reserve cover/overflow-hidden frames for decorative photos.',
      '- Keep the existing style system; new rules belong in the existing <style> block unless asked otherwise.',
    ].join('\n'),
  },
  'new-page-restyle': {
    description: 'plan_page brief flow, write_document, brief pin/extract, restyle, docx-friendly',
    content: [
      '# New page, briefs and restyle guide',
      '## Creating a new page: questionnaire → brief → system writes the page',
      '1. If real trade-offs are open (audience, scenario, tone, focus, length), call ask_clarification with 2–4 topic-specific questions; skip when already stated.',
      '2. Call plan_page mode "new" (empty document) or "redesign" (rebuild whole page) with at most three sentences of notes. The system drafts the brief from this conversation — core hook, style directions, sections, reference material — and shows it as style tiles. Everything the page needs must be in the conversation first.',
      '3. After confirm the system writes the page (streamed into preview) and the tool result reports what was written. You never write whole pages; reply with one or two sentences.',
      '4. Use web_search before plan_page for current information; the brief writer reads findings/sources from the conversation so they get attributed.',
      '- Content-first requests (article, guide, memo, announcement) use write_document instead of plan_page.',
      '- Pinned brief: new content follows it. "Change the style" = plan_page "restyle" then update --brief-* with apply_ops. "Extract the brief" without one = plan_page "extract"; the writer reads the page.',
      '## Page-wide restyle (Restyle / Theme)',
      '- Read every <style> block first (and list unreadable <link> sheets); then change CSS rules and --brief-* in one apply_ops batch of str_replace.',
      '- Restyle keeps structure: no element added/removed/moved, no text changed. Pages without --brief-* variables: first hoist scattered colors/fonts into :root, then unify.',
      '- A theme change starts with plan_page mode "restyle" (notes = mood); after confirm update --brief-* and related rules.',
      '- DOM structure changes (columns, card grids, merged sections) go through plan_page first; the brief\'s layout fields are where the user confirms.',
      '- Pages styled by an external CSS framework can only be restyled through their class lists; say so.',
      '## Word-export friendly HTML (only when docx_friendly=true or user asks for Word/DOCX)',
      '- Linear block flow with semantic tags (h1–h3, p, ul/ol, table with thead, figure/figcaption). Side-by-side content as a table with <colgroup> percentages; flowing two columns as CSS columns.',
      '- Avoid position: absolute/fixed, transforms and vw/vh for structure; gradients/shadows/radius may decorate but must not carry information.',
      '- Page breaks via `break-before: page`; keep headings with content via `break-after: avoid`; `break-inside: avoid` on cards/figures/table rows.',
    ].join('\n'),
  },
  images: {
    description: 'search/generate/placement, attachment://, existing image display',
    content: [
      '# Images guide',
      '- Search the web with search_images and place a result via apply_ops (<img src=imageUrl>), or generate one with generate_image (it inserts the image). Keep existing assets/user paths; chat attachments use attachment://<file name> in apply_ops (the app substitutes the file). Never write base64 and never ask the user to paste base64.',
      '- To change display (size, fit, cropping, position) use set_style/set_attr on that sid and leave its src alone. Never re-type an unread src; never re-type a data: src — if rewriting is unavoidable, reference attachment://<file name> again.',
      '- If no image provider is available, generate_image is hidden and its note appears in context; use search_images instead.',
    ].join('\n'),
  },
  citations: {
    description: 'htmlnav citation links',
    content: [
      '# Citations guide',
      '- Cite document content as [short label](htmlnav://sid/N) with N from the current outline; clickable jump. Only cite existing sids.',
    ].join('\n'),
  },
}

export const HTML_GUIDE_NAMES = Object.keys(HTML_GUIDE_CATALOG)

export function htmlGuideCatalogSummary(): string {
  return Object.entries(HTML_GUIDE_CATALOG)
    .map(([name, entry]) => `${name} — ${entry.description}`)
    .join('; ')
}

export function loadHtmlGuides(
  names: readonly string[],
): { ok: true; content: string } | { ok: false; error: string } {
  const unknown = names.filter((name) => !HTML_GUIDE_CATALOG[name])
  if (unknown.length > 0)
    return {
      ok: false,
      error: `Unknown guide(s): ${unknown.join(', ')}. Available: ${HTML_GUIDE_NAMES.join(', ')}`,
    }
  return {
    ok: true,
    content: names.map((name) => HTML_GUIDE_CATALOG[name]!.content.trim()).join('\n\n---\n\n'),
  }
}