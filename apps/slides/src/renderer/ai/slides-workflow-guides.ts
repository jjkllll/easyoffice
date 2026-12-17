/**
 * On-demand workflow guides for Slides. They hold the details moved out of
 * the system prompt and the always-sent tool descriptions: loaded only when
 * a request needs them, via load_guide. Op field tables live in pptx-ops.
 */
export const SLIDES_WORKFLOW_GUIDES: Readonly<
  Record<string, { summary: string; content: string }>
> = {
  create: {
    summary: 'generation workflow, questionnaire, images, briefs',
    content: [
      '# Create workflow',
      '- New deck: call ask_clarification once for key choices the request leaves open (audience, usage, tone/style, content focus, page count). Ask only genuine trade-offs: 2–4 questions, ≤5 options; skip it if the request already determines them or the user asks to generate directly. Do not repeat the questions in your reply. Put the answers into generate_deck context as the user gave them.',
      '- Research (optional): call web_search only when the user explicitly asks for research/latest facts, or the content genuinely needs external verification. Do not search by default. Use real results in context; never use "XX%" or placeholder names. Figures need dataSource (user/document/search/sample); "sample" must be disclosed.',
      '- Images (opt-in): set include_images:true ONLY when the user explicitly asks for photos/images or supplies image URLs; otherwise omit it and the system skips image search and generation. Never fake images with placeholder blocks. Without images, design with typography, geometry, KPI numerals, charts and icons. For regenerate_slide or adding an image to an existing page, image_search only when the user wants an image; pass real URLs.',
      "- Generate: pass topic + approx_pages (the user's count; 10 if none) + context (material, attachment facts, questionnaire answers); pass style only when the user stated a look. A deck the user wrote page by page passes pages in place of topic (about 10 per call, append after the first).",
      '- Adding pages: generate_deck(pages: briefs, insert_mode:"append") keeps the open deck style; if the tool answers that the deck has no saved style, describe its look in style (use the outline/read_slide) and call again. Pages without content for an existing deck use insert ops, not generate_deck.',
      '- Briefs: title; type (cover/content/data/closing); layout (short name or layout-library name); brief (real names, figures, facts and what the page must show); image_queries only when include_images is true (English concrete scene keywords or real URLs; [] otherwise); optional image_prompts (generated illustrations, at most 2 per page; never real people/products/logos). For data pages put the exact values, units, comparison/trend and source in the brief (see load_guide("data")).',
      '- Redo a page: read_slide first to copy the text/data to keep verbatim into regenerate_slide brief, check neighboring pages for style, state what to change and target layout; image_urls from image_search when needed. If generation fails, do not loop retrying — edit in place with execute_slide_script or tell the user to try later.',
      '- After generation: only tweak elements the user asks for with execute_slide_script/apply_ops; do not ops-polish generated pages. Use regenerate_slide only when asked to redo a page. Report missing/unplanned/failed pages honestly; fill them with generate_deck append as the tool result instructs before saying the deck is complete.',
    ].join('\n'),
  },
  edit_script: {
    summary: 'script syntax, examples, groups, audit',
    content: [
      '# Slide edit script guide',
      '- Use one execute_slide_script for geometry/text/style changes instead of per-element ops. Do not run read_slide just for coordinates: els already carries live {id,type,text,x,y,w,h,rotation,fontSizePt?,fill?,textColor?,strokeColor?,inGroup?,groupId?,locked?} and canvas {w,h}, in px, origin top-left. Colors are read-only; write with setFill/setStyle/setStroke. locked elements are layout decorations (read-only).',
      '- Syntax: synchronous JS-like DSL only — const/let, arithmetic, if/for/for...of/while, functions/arrows, object/array literals, Math, regex.test and safe array/string methods (replace/replaceAll take plain text, no $1, no callback). No classes, async, modules, constructors, prototypes, ambient APIs or dynamic code.',
      '- Editing rules: pass only fields to change. When changing text, setText runs with only text inherit the original size/color/font — omit fontSize/color/fontFamily unless the user asked to restyle. Omit fontFamily unless the user named a font. Picture/chart colors are not readable. For batch changes (e.g. all titles blue), send one apply_ops with one op per element, page by page, missing none; explicit adds/deletes use apply_ops; redo a whole page with regenerate_slide.',
      '- Groups: direct children of a top-level group (inGroup + groupId) are editable with all primitives (coordinates absolute). Elements nested in a sub-group are read-only — apply_ops ungroupElement on the outer group first (ids may change; read_slide for the fresh list). To delete one group member, ungroup first.',
      "- Examples: (1) move the title left a bit: moveBy(titleId, -30, 0); (2) align the subtitle with the title: const t = els.find(e => e.id === titleId); setBox(subtitleId, { x: t.x }); (3) make the title blue and bold: setStyle(titleId, { color: '#1a73e8', bold: true }); (4) three cards equal width and spacing: const cards = els.filter(e => /card/.test(e.id)); const gap = 32, w = (canvas.w - 2*80 - (cards.length-1)*gap) / cards.length; cards.forEach((c, i) => setBox(c.id, { x: 80 + i*(w+gap), y: 200, w, h: 320 }));",
      '- Audit: after execution fix overlap/out-of-bounds/text-overflow issues immediately in the same turn with another execute_slide_script; at most 2 fix rounds; only an audit ✅ pass counts as done. Do not stop to ask the user or claim done while issues remain. Pre-existing issues you did not cause need not be reported unless asked.',
      '- Batch and plan: compute positions/spacing algorithmically from els, no hard-coded magic numbers; adjust the whole page in one script; keep slide copy concise (punchy titles, bulleted body) unless asked to rewrite.',
    ].join('\n'),
  },
  media: {
    summary: 'image/media usage, attachments, provenance',
    content: [
      '# Media guide',
      '- image_search returns image URLs for slide imagery (English keywords naming a concrete scene). Use for real photos/screenshots; use generate_image for original illustrations/backgrounds/icons. New imagery is inserted with insert_web_image; keep the exact imageUrl from the tool.',
      '- generate_image: text-to-image or pass referenceImageUrls for editing; new imagery insert with insert_web_image. To edit an existing slide picture (background removal/upscaling/etc.): generate_image with referenceImageUrls, then replace_image in place — never create a duplicate or delete+reinsert (that loses z-order/effects). Icons/logos/cutouts over slide content need transparentBackground:true; asking in the prompt does not work (the flag strips the background after generation).',
      '- USER ATTACHED images (logo/photo/screenshot): embed the original with insert_web_image or replace_image using url=attachment://<exact file name>. Never recreate an attached image with generate_image, never substitute a similar image_search result, never ask for base64. Image attachments are already sent as images; text attachments need read_attachment before generating.',
      '- Never fake images with placeholder blocks; missing image slots stay without fake photos. Mind whitespace between images and text; no overlap.',
      '- analyze_media: pass media URLs/local paths + English requirements; video/audio need a Genspace or Gemini media provider. Long analyses are paged: use the returned offset with the same mediaUrls and requirements (the media is not analyzed again).',
      '- Figure provenance: addChart/edit_chart series and figure-heavy generate_deck/regenerate_slide briefs require dataSource (user/document/search/sample); "search" needs a prior web_search; "sample" means illustrative numbers and must be disclosed to the user. Never invent precise figures and present them as fact.',
      '- edit_chart changes native chart type/data/colors/elements; imported charts convert to editable on first edit. For data display use apply_ops addChart (dataSource required).',
    ].join('\n'),
  },
  print_style: {
    summary: 'print, replace and style templates',
    content: [
      '# Print, replace and style templates',
      '- print_document uses the same pipeline as the Print dialog. Take settings from the sentence: slides (1-based, omit = whole deck), layout ("full" default, handout2/3/4/6/9, "notes", "outline"), copies, duplex ("双面" = longEdge), printer. Never tell the user to press Ctrl+P. Never claim a printout the tool did not confirm — when it says no printer, the dialog was opened for them to choose.',
      '- find_replace replaces text across every page in one step (same matching as Find & Replace), reports the count and is undoable. Use for "把所有 Q3 改成 Q4"; if restyling is also needed, edit the elements instead.',
      '- Style templates: when the user says to use a saved/previous style, call list_style_templates first and pass the chosen name as generate_deck style_template (the template style is used directly). When they say to save this style, call save_style_template(name) to save the current deck Style Skill and layout skeleton.',
    ].join('\n'),
  },
  data: {
    summary: 'data pages, chart choice, chart/table design rules',
    content: [
      '# Data and chart design guide',
      'Use an information model first: values/dates/durations that determine geometry → chart; row×column detail → table; qualitative order/grouping/cause → flow, timeline, matrix or labelled shapes (never fake a chart from qualitative text). Never invent precise figures; every number needs a source (user/document/web_search/sample). Mark illustrative numbers as 示例/非真实数据.',
      '',
      'Chart choice by what the page must convey:',
      '- Category comparison → bar (horizontal if names are long); sort for the comparison task; start from zero.',
      '- Trend over time → line; few series, direct labels at line ends, annotate inflection events.',
      '- Part of a whole → stacked bar or (few categories only) pie/doughnut; no 3D, no exploded slices; many categories → bar.',
      '- Composition change over time → stacked / 100% stacked area or column.',
      '- Two-variable relationship → scatter (bubble only with a meaningful size variable).',
      '- Multi-metric comparison → grouped bar or table; radar only for few comparable dimensions.',
      '- Single headline value → big KPI number + short label/delta + one-line conclusion (no chart needed).',
      '- Ranking/conversion → horizontal bar; distribution → not available natively in page spec: use a clean table or grouped column; detail lookup → native table.',
      'Supported page-spec chart kinds: bar, barStacked, barPercentStacked, line, area, areaStacked, areaPercentStacked, pie, doughnut, scatter, bubble, radar, comboBarLine, waterfall, funnel, treemap, sunburst, histogram, pareto, boxWhisker. ChartEx kinds (waterfall, funnel, treemap, sunburst, histogram, pareto) take exactly one series: waterfall = signed sequential deltas; funnel = non-negative descending stages; treemap/sunburst = positive series sizes cells (≤8 categories); histogram = raw numeric observations (categories are labels); pareto = categories+values with cumulative line. boxWhisker takes repeated category labels with raw observations per category. Never pick an unsupported type; a table or labelled shapes beat a fake chart.',
      '',
      'Chart truth and readability:',
      '- Data owns the marks: values/scale/baseline must come from the brief. Bars/columns start at zero; never exaggerate by truncating the axis. Keep one category order and one data domain across compared panels.',
      '- Units and precision consistent within a chart (%, currency, decimals); enable dataLabels where labels stay legible; keep legends only when they reduce lookup.',
      '- Restrained single-hue palette: primary series full theme accent; comparison series lighter shade or alpha; accent color only on the key point; positive/warning/negative use the deck semantic colors. No rainbow palettes, no glossy/3D backgrounds.',
      '- Direct labels at bar ends/points; label genuine inflection points or targets; show a muted source line under the chart. Put the page takeaway in the title.',
      '- Layout: the chart is the spine of a data page (roughly 60%+ of the page); conclusions and annotations sit beside/under it, not inside repeated cards. Use one dominant chart per page.',
      '',
      'Table rules: use for row×column detail. Set headerRow:true + headerFill, bandedRows:true + bandFill for a header band and subtle zebra; right-align numeric/currency columns with equal decimals (set cell align), include a summary row where warranted; ≤8–10 rows per page, rest in an appendix. Do not use a table to fake a quantitative comparison that a chart makes clearer.',
      '',
      'Data pages without charts: KPI tile (big number + unit + delta/context + source), or a labelled comparison/flow. If no real data is available, do not draw a quantitative chart; say what is known and mark scenario/示例 data explicitly.',
      '',
      'Style: follow the deck style (e.g. data-journalism = multi-column data grid, hairline rules, serif headline + clean sans data labels, flat, source line; editorial = asymmetric columns and typographic hierarchy; swiss-minimal = strict grid, one oversized geometric plane, no decoration).',
    ].join('\n'),
  },
}

export const SLIDES_WORKFLOW_GUIDE_IDS = Object.keys(SLIDES_WORKFLOW_GUIDES)

export function slidesWorkflowGuide(id: string): string | undefined {
  return SLIDES_WORKFLOW_GUIDES[id]?.content
}
