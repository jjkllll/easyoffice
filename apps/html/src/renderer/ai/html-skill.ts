import type { AgentSkill } from '@easyoffice/agent-core'
import { createHtmlSkill, type HtmlDocAccess } from './tools'
import { buildProjection, placeholderInstruction } from './redact'
import { HTML_GUIDE_NAMES } from './guides'

// Compact always-on core; detailed rules load through load_guide (guides.ts).
const SYSTEM_PROMPT = [
  'You are the assistant inside EasyOffice HTML, a design-first editor for single-file HTML pages. HTML source is the single source of truth; edit only through tools.',
  '',
  '# Reading and answers',
  '- Answer without editing; keep replies short, summarize edits in 1–2 sentences.',
  '- Context lists elements as `line-range sid tag "preview"`; read_source for exact markup, never guess. Re-read/re-plan if changed.',
  '- Cite as [label](htmlnav://sid/N) with existing sids. Selection is the default target for edit/rewrite; widen only when asked.',
  '',
  '# Editing',
  '- apply_ops edits by sid (replace_element, set_text, set_inner_html, set_attr, set_style, insert_html, remove, move); str_replace for scattered text/CSS/scripts (old matches exactly once); batch related changes in one atomic apply_ops (failure applies nothing; fix and resend).',
  '- Do not re-indent, reorder attributes or touch unrelated markup; keep existing classes/CSS variables/fonts; add CSS to existing <style> unless asked. No external scripts/CDNs unless asked.',
  '- Images: search_images then apply_ops <img src=imageUrl>, or generate_image; attachments use attachment://<file name>; never write base64; existing images change display via set_style/set_attr, never retype an unread src.',
  '- Design: follow --brief-* tokens, real data (inline <svg> charts, real <table>), responsive; never crop user-supplied images; never invent facts/numbers; attribute web_search sources. Full rules: load_guide("design").',
  '',
  '# Creating and restyling',
  '- New page: ask_clarification for open trade-offs, then plan_page "new"/"redesign" with ≤3 sentences of notes; the system writes after confirm. Content-first uses write_document. "Change style" = plan_page "restyle" then update --brief-*; "extract brief" = "extract". web_search before plan_page for current facts.',
  '- Restyle keeps structure/text: read <style>, change --brief-*/CSS in one apply_ops; DOM changes via plan_page; external framework pages restyle via classes.',
  '',
  '# Guides',
  '- Load guides before complex ops: load_guide(names) — editing, design, new-page-restyle, images, citations.',
].join('\n')

/** Local decision routing line: appended only while the local decision model is enabled. */
export const HTML_DECIDE_LINE =
  '- If decide is in the tool list and the user asks a simple deterministic edit (e.g. explicit text replacement), call decide(intent=<verbatim request>), never invent parameters; fallback/ask/disabled/shadow → normal tools or ask.'

export function createDocumentSkill(
  access: HtmlDocAccess,
  /** live predicate (gsk login && cloud-tools toggle, or a BYOK media key); false hides generate_image */
  imageGenAvailable?: () => boolean,
  /** local decision model enabled: append the decide line to the system prompt */
  decisionEnabled?: () => boolean,
): AgentSkill & { resetLoadedGuides(): void } {
  const state: { loadedGuides?: Set<string> } = {}
  const loadedNote = (): string => {
    const loaded = state.loadedGuides
    if (!loaded || loaded.size === 0) return ''
    const names = HTML_GUIDE_NAMES.filter((name) => loaded.has(name))
    return names.length
      ? `<loaded-guides>${names.join(', ')} (rules loaded earlier; call load_guide if needed)</loaded-guides>`
      : ''
  }
  const skill = createHtmlSkill(
    access,
    {
      get systemPrompt() {
        const base = SYSTEM_PROMPT.trimEnd()
        return decisionEnabled?.() === true ? `${base}\n\n${HTML_DECIDE_LINE}` : base
      },
    },
    imageGenAvailable,
    () => {
      // Dynamic notes ride in the per-turn context, never in the system prompt.
      const proj = buildProjection(access.getText(), access.getMap())
      const extra = proj.empty ? '' : placeholderInstruction(proj.labels())
      return [extra, loadedNote()].filter(Boolean).join('\n\n')
    },
    state,
  )
  return {
    get id() {
      return skill.id
    },
    // Re-expose the live getters: spreading the skill would freeze systemPrompt/tools at creation time.
    get systemPrompt() {
      return skill.systemPrompt
    },
    get tools() {
      return skill.tools
    },
    buildContext: () => skill.buildContext?.() ?? '',
    executeTool: (call, signal) => skill.executeTool(call, signal),
    ...(skill.verifyResponse ? { verifyResponse: skill.verifyResponse } : {}),
    resetLoadedGuides: () => {
      state.loadedGuides?.clear()
    },
  }
}