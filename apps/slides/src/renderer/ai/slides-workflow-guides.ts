/**
 * On-demand workflow guides for Slides. They hold the details moved out of
 * the system prompt and the always-sent tool descriptions: loaded only when
 * a request needs them, via load_guide. Op field tables live in pptx-ops.
 */
export const SLIDES_WORKFLOW_GUIDES: Readonly<
  Record<string, { summary: string; content: string }>
> = {
  create: {
    summary: 'create deck workflow',
    content: [
      '# Create workflow',
      '- New deck: ask_clarification once for key choices left open (audience, usage, tone, focus, page count) as 2–4 questions, ≤5 options; only genuine trade-offs; skip if determined or user asks to generate directly; don\'t repeat questions; pass answers in generate_deck context.',
      '- Research optional: web_search only when requested or facts need verification; never by default; use real results; no "XX%"/placeholder names; figures need dataSource (user/document/search/sample; sample disclosed).',
      '- Images opt-in: include_images:true only when user asks for photos/images or supplies URLs; otherwise omit; never fake images — use typography, geometry, KPI, charts, icons. For regenerate_slide/adding an image, image_search only when the user wants one; pass real URLs.',
      '- Generate: topic + approx_pages (user count; 10 if none) + context (material, attachment facts, answers); style only if user stated a look. User-written decks pass pages (~10/call; append after first).',
      '- Adding pages: pages + insert_mode:"append" keeps style; if the tool reports no saved style, describe the look in style and retry. Pages without content for an existing deck use insert ops.',
      '- Briefs: title; type (cover/content/data/closing); layout; brief (real names, figures, facts, what to show); image_queries only when include_images (English scene keywords or real URLs; [] otherwise); optional image_prompts (max 2; never real people/products/logos). Data briefs include exact values, units, comparison/trend and source (load_guide("data")).',
      '- Redo page: read_slide first; keep original text/data verbatim in regenerate_slide brief; check neighbors; state changes/layout; image_urls from image_search if needed. On failure don\'t loop — use execute_slide_script or tell the user to retry.',
      '- After generation: only tweak user-requested elements via execute_slide_script/apply_ops; don\'t ops-polish generated pages; regenerate_slide only when asked. Report missing/unplanned/failed pages honestly; fill them via generate_deck append as instructed.',
    ].join('\n'),
  },
  edit_script: {
    summary: 'script syntax, examples, audit',
    content: [
      '# Slide edit script guide',
      '- One execute_slide_script per page for geometry/text/style changes instead of per-element ops. No read_slide for coordinates: els has live {id,type,text,x,y,w,h,rotation,fontSizePt?,fill?,textColor?,strokeColor?,inGroup?,groupId?,locked?} and canvas {w,h}, px, origin top-left; colors read-only (setFill/setStyle/setStroke); locked = decoration.',
      '- Syntax: synchronous JS-like DSL — const/let, arithmetic, if/for/for...of/while, functions/arrows, object/array literals, Math, regex.test, safe array/string methods (replace/replaceAll plain text, no $1/callback). No classes, async, modules, constructors, prototypes, ambient APIs, dynamic code.',
      '- Editing: pass only changed fields. setText with only text inherits original size/color/font — omit fontSize/color/fontFamily unless asked; omit fontFamily unless named. Picture/chart colors not readable. Batch changes (e.g. all titles blue): one apply_ops with one op per element, page by page; explicit adds/deletes use apply_ops; whole-page redo uses regenerate_slide.',
      '- Groups: direct children of a top-level group (inGroup + groupId) are editable (absolute coordinates); nested sub-group elements are read-only — ungroupElement on outer group first (ids may change; read_slide fresh); to delete a member, ungroup first.',
      "- Examples: move title left: moveBy(titleId,-30,0); align subtitle: const t=els.find(e=>e.id===titleId); setBox(subtitleId,{x:t.x}); blue bold title: setStyle(titleId,{color:'#1a73e8',bold:true}); equal cards: const cards=els.filter(e=>/card/.test(e.id)); const gap=32,w=(canvas.w-160-(cards.length-1)*gap)/cards.length; cards.forEach((c,i)=>setBox(c.id,{x:80+i*(w+gap),y:200,w,h:320}));",
      '- Audit: fix overlap/out-of-bounds/text-overflow immediately with another execute_slide_script; max 2 rounds; only ✅ pass counts as done; don\'t stop/claim done while issues remain; pre-existing issues not caused here need not be reported unless asked.',
      '- Batch/plan: compute positions/spacing from els, no magic numbers; adjust whole page in one script; keep copy concise unless asked to rewrite.',
    ].join('\n'),
  },
  media: {
    summary: 'image/media, attachments, provenance',
    content: [
      '# Media guide',
      '- image_search returns imageUrls for slide imagery (English concrete scene keywords): real photos/screenshots. generate_image creates illustrations/backgrounds/icons. Insert new imagery with insert_web_image using the exact imageUrl.',
      '- generate_image: text-to-image or referenceImageUrls edit. To edit a slide picture: generate_image(referenceImageUrls) → replace_image in place (never duplicate/delete+reinsert — loses z-order/effects). Icons/logos/cutouts need transparentBackground:true.',
      '- USER ATTACHED images: use insert_web_image or replace_image with url=attachment://<exact file name>; never recreate with generate_image, substitute image_search, or ask for base64. Images are already sent; text attachments need read_attachment.',
      '- Never fake images with placeholders; missing slots stay empty; whitespace between images and text; no overlap.',
      '- analyze_media: mediaUrls/local paths + English requirements; video/audio need EasyOffice or Gemini provider; long analyses page via offset with same inputs (not re-analyzed).',
      '- Data provenance: addChart/edit_chart series and figure-heavy briefs need dataSource (user/document/search/sample; search needs web_search; sample disclosed); never present invented figures as fact.',
      '- edit_chart changes native chart type/data/colors/elements; imported convert on first edit; for data display use apply_ops addChart (dataSource required).',
    ].join('\n'),
  },
  print_style: {
    summary: 'print, replace, templates',
    content: [
      '# Print, replace and style templates',
      '- print_document uses the Print dialog pipeline: derive slides (1-based; omit = all), layout ("full" default; handout2/3/4/6/9; "notes"; "outline"), copies, duplex ("双面" = longEdge), printer. Never tell the user Ctrl+P; if no printer the dialog opens — say so, never claim a printout.',
      '- find_replace replaces across every page in one step (same as Find & Replace), reports count, undoable; for "把所有 Q3 改成 Q4"; restyling needs element edits.',
      '- Templates: use list_style_templates and pass the chosen name/id as generate_deck style_template; save with save_style_template(name) (Style Skill + layout skeleton).',
    ].join('\n'),
  },
  data: {
    summary: 'data/chart/table rules',
    content: [
      '# Data and chart design guide',
      'Information model first: values/dates/durations that determine geometry → chart; row×column detail → table; qualitative order/grouping/cause → flow, timeline, matrix or labelled shapes (never fake a chart from qualitative text). Every number needs a source (user/document/web_search/sample); never invent precise figures; mark illustrative numbers 示例/非真实数据.',
      '',
      'Chart choice by what the page must convey:',
      '- Category comparison → bar (horizontal if names are long); sort for the comparison; start from zero.',
      '- Trend over time → line; few series, direct labels at line ends, annotate inflection events.',
      '- Part of a whole → stacked bar or (few categories) pie/doughnut; no 3D/exploded slices; many categories → bar.',
      '- Composition change over time → stacked / 100% stacked area or column.',
      '- Two-variable relationship → scatter (bubble only with meaningful size).',
      '- Multi-metric comparison → grouped bar or table; radar only for few comparable dimensions.',
      '- Single headline value → big KPI number + short label/delta + one-line conclusion (no chart).',
      '- Ranking/conversion → horizontal bar; distribution → clean table or grouped column; detail lookup → native table.',
      'Supported page-spec kinds: bar, barStacked, barPercentStacked, line, area, areaStacked, areaPercentStacked, pie, doughnut, scatter, bubble, radar, comboBarLine, waterfall, funnel, treemap, sunburst, histogram, pareto, boxWhisker. ChartEx kinds (waterfall, funnel, treemap, sunburst, histogram, pareto) take exactly one series: waterfall = signed sequential deltas; funnel = non-negative descending stages; treemap/sunburst = positive series sizes cells (≤8 categories); histogram = raw numeric observations; pareto = categories+values with cumulative line. boxWhisker takes repeated category labels with raw observations. Never pick an unsupported type; a table or labelled shapes beat a fake chart.',
      '',
      'Chart truth and readability:',
      '- Data owns the marks: values/scale/baseline from the brief. Bars/columns start at zero; never truncate the axis; keep one category order and data domain across compared panels.',
      '- Units/precision consistent within a chart (%, currency, decimals); dataLabels where legible; legends only when they reduce lookup.',
      '- Restrained single-hue palette: primary = theme accent; comparison = lighter shade/alpha; accent only on key points; semantic colors for positive/warning/negative. No rainbow or glossy/3D backgrounds.',
      '- Direct labels at bar ends/points; label genuine inflection points/targets; muted source line under the chart; page takeaway in the title.',
      '- Layout: chart is the spine (~60%+ of page); conclusions/annotations beside/under it, not in repeated cards; one dominant chart per page.',
      '',
      'Table rules: for row×column detail, set headerRow:true + headerFill, bandedRows:true + bandFill; right-align numeric/currency columns with equal decimals (set cell align), include a summary row where warranted; ≤8–10 rows per page; rest in an appendix. Don\'t use a table to fake a comparison a chart makes clearer.',
      '',
      'Data pages without charts: KPI tile (big number + unit + delta/context + source), or a labelled comparison/flow. If no real data, do not draw a quantitative chart; say what is known and mark scenario/示例 data explicitly.',
      '',
      'Style: follow the deck style (data-journalism = multi-column data grid, hairline rules, serif headline + clean sans data labels, flat, source line; editorial = asymmetric columns/typographic hierarchy; swiss-minimal = strict grid, one oversized geometric plane, no decoration).',
    ].join('\n'),
  },
}

export const SLIDES_WORKFLOW_GUIDE_IDS = Object.keys(SLIDES_WORKFLOW_GUIDES)

export function slidesWorkflowGuide(id: string): string | undefined {
  return SLIDES_WORKFLOW_GUIDES[id]?.content
}