import { describe, expect, it } from 'vitest'
import {
  OUTLINE_PROMPT,
  pageSpecPrompt,
  STYLE_SKILL_PROMPT,
} from '@easyoffice/pipelines/slides/prompts'
import systemPrompt from '../src/renderer/ai/prompts/system.md?raw'
import {
  STYLE_PRESETS,
  matchStylePreset,
  selectStylePreset,
  stylePresetSkill,
} from '@easyoffice/pipelines/slides/style-presets'
import { parseDeckStyle } from '@easyoffice/pipelines/slides/deck-style'

describe('generation prompts', () => {
  it('fills every placeholder', () => {
    const page = pageSpecPrompt(960, 720)
    for (const prompt of [page, STYLE_SKILL_PROMPT, OUTLINE_PROMPT]) {
      expect(prompt).not.toContain('{{')
      expect(prompt).toBe(prompt.trimEnd())
    }
    expect(page).toContain('## Canvas\n960x720 px, origin top-left.')
  })

  it('quotes the shared layout library and anti-patterns', () => {
    expect(OUTLINE_PROMPT).toContain('\n- cover: `cover_typography_hero`')
    expect(OUTLINE_PROMPT).toContain('\n- data: `kpi_cards_row`')
    expect(pageSpecPrompt(1280, 720)).toContain('\n- Rainbow cards:')
  })

  it('teaches the page prompt the layout containers', () => {
    const page = pageSpecPrompt(1280, 720)
    expect(page).toContain('{"type":"row","x":80,"y":220,"w":1120,"gap":24,"children":[')
    expect(page).toContain('"fit":"shrink"')
  })

  it('describes what containers are good for without ordering them, and sets no counts', () => {
    const page = pageSpecPrompt(1280, 720)
    expect(page).toContain('- Containers are the reliable way to stack and repeat things')
    expect(page).not.toMatch(
      /ONE column|every group of stacked|at most 4-5|self-check|never for every card/,
    )
    expect(OUTLINE_PROMPT).not.toMatch(/get images by default|at least three different/)
    expect(systemPrompt).not.toMatch(/Step E|2–4 elements per page|get images by default/)
  })

  it('leaves the design to the model: no layout menu, no hook formula, no size or palette recipe', () => {
    expect(STYLE_SKILL_PROMPT).toContain('"language": "A short paragraph in your own words."')
    expect(STYLE_SKILL_PROMPT).toContain(
      '"fonts": {"title":"Font Name","latin":"Font Name","body":"Font Name"}',
    )
    expect(STYLE_SKILL_PROMPT).not.toMatch(
      /cover_typography_hero|highest priority|28-60|at least 2/,
    )
    expect(OUTLINE_PROMPT).toContain('Layout names in common use (a vocabulary, not a menu):')
    expect(OUTLINE_PROMPT).not.toMatch(/Selection criteria|at most 20|tension|must not/)
    const page = pageSpecPrompt(1280, 720)
    expect(page).toContain('the composition, the hierarchy and the emphasis are yours to decide')
    expect(page).not.toMatch(/32-48|visual anchor|use the whole page|one stroke weight/)
  })

  it('says what a retest showed the pages had to guess', () => {
    const page = pageSpecPrompt(960, 720)
    expect(page).toContain('1 px is 0.75 pt')
    expect(page).toContain('"flipV":true draws it from bottom-left to top-right')
    expect(page).toContain('their coordinates are not positions to copy')
    expect(page).toContain('A cover or a closing page is not a content page')
    expect(page).toContain('let the body reach the bottom margin')
    expect(page).toContain(
      'something the deck style or the page brief explicitly asks for is not one',
    )
    expect(STYLE_SKILL_PROMPT).toContain('how the cover and the closing page are treated')
    expect(STYLE_SKILL_PROMPT).not.toContain('"backgrounds":{"cover"')
    expect(OUTLINE_PROMPT).toContain('in one short sentence (about 25 words or 40 CJK characters')
  })

  it("draws the look from the subject and names the looks that are nobody's choice", () => {
    expect(STYLE_SKILL_PROMPT).toContain('it comes from the subject')
    expect(STYLE_SKILL_PROMPT).toContain('A stated preference always wins')
    expect(STYLE_SKILL_PROMPT).toContain('Spend the boldness in one place')
    const page = pageSpecPrompt(1280, 720)
    expect(page).toContain('\n- Numbered markers (01 / 02 / 03) on items that are not a sequence')
    expect(page).not.toMatch(/eyebrow/)
  })

  it('leaves the number of photos and their fit to the page plan', () => {
    const page = pageSpecPrompt(1280, 720)
    expect(page).toContain('Photos may only use URLs from the "available images" list')
    expect(page).not.toMatch(/At most 3 image|stock photo/)
  })

  it('sizes type in points everywhere and no longer speaks of HTML', () => {
    expect(STYLE_SKILL_PROMPT).toContain('Sizes are in pt')
    expect(STYLE_SKILL_PROMPT).not.toMatch(/\dpx|\]px/)
    for (const prompt of [systemPrompt, OUTLINE_PROMPT, STYLE_SKILL_PROMPT]) {
      expect(prompt).not.toMatch(/HTML|CSS/)
    }
  })

  it('ships eight built-in style presets that parse as complete DeckStyles', () => {
    expect(STYLE_PRESETS.length).toBeGreaterThanOrEqual(8)
    for (const preset of STYLE_PRESETS) {
      const text = stylePresetSkill(preset.id)
      expect(text).toBeTruthy()
      const parsed = parseDeckStyle(text!)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) {
        expect(parsed.style.colors.background).toBeTruthy()
        expect(parsed.style.colors.text).toBeTruthy()
        expect(parsed.style.fonts.body).toBeTruthy()
        expect(Object.keys(parsed.style.text).length).toBeGreaterThan(0)
        expect(parsed.style.language.length).toBeGreaterThan(20)
      }
    }
  })

  it('chooses a style preset by subject and falls back to editorial', () => {
    expect(selectStylePreset('2026 年度财务数据报告').id).toBe('data-journalism')
    expect(selectStylePreset('人工智能产品发布会').id).toBe('dark-tech')
    expect(selectStylePreset('新人入职培训课件').id).toBe('soft-rounded')
    expect(selectStylePreset('今天天气不错').id).toBe('editorial')
    expect(matchStylePreset('人工智能概念科普')?.id).toBe('dark-tech')
    expect(matchStylePreset('今天天气不错')).toBeUndefined()
  })

  it('keeps every style preset readable: strong text contrast and usable roles', () => {
    const lum = (hex: string) => {
      const c = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
    }
    const contrast = (a: string, b: string) => {
      const l1 = lum(a)
      const l2 = lum(b)
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
    }
    for (const preset of STYLE_PRESETS) {
      const parsed = parseDeckStyle(stylePresetSkill(preset.id)!)
      if (!parsed.ok) throw new Error(preset.id)
      const { colors, text } = parsed.style
      expect(contrast(colors.text, colors.background)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(colors.muted, colors.background)).toBeGreaterThanOrEqual(3)
      expect(contrast(colors.accent1, colors.background)).toBeGreaterThanOrEqual(3)
      expect(text.body.sizePt).toBeGreaterThanOrEqual(12)
      expect(text.title.sizePt).toBeGreaterThanOrEqual(24)
    }
  })
})
