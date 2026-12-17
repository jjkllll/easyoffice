/**
 * Built-in visual style presets adapted from the ppt-master visual-style catalog.
 * Each preset is a complete DeckStyle (colors, fonts, text roles, box styles and
 * a executable 'language' paragraph) so generate_deck can instantiate a designed
 * look without a free-form style LLM call. Presets are deterministic and keep
 * the same names/shape the page spec already understands.
 */
import { formatDeckStyle, type DeckStyle, type TextStyle } from './deck-style'

export interface StylePreset {
  id: string
  label: string
  description: string
  style: DeckStyle
}

const FRAME = (titleY: number, contentY: number) =>
  ` Content page frame: title box x=72 y=${titleY} w=1136; content begins at y=${contentY}; footer/source line x=72 y=672 w=960; page number x=1160 y=672 w=48. Cover and closing pages may leave this frame.`

function style(input: {
  colors: Record<string, string>
  fonts: Record<string, string>
  text: Record<string, TextStyle>
  boxes?: Record<string, Record<string, unknown>>
  language: string
}): DeckStyle {
  return {
    v: 1,
    colors: input.colors,
    backgrounds: {},
    fonts: input.fonts,
    text: input.text,
    boxes: input.boxes ?? {},
    language: input.language,
  }
}

const PRESETS: StylePreset[] = [
  {
    id: 'data-journalism',
    label: '数据新闻 / 出版级信息密度',
    description: '多栏数据网格、图表与表格为页面脊柱、克制强调色、来源行',
    style: style({
      colors: {
        background: '#FDFDFB',
        text: '#111827',
        muted: '#6B7280',
        accent1: '#1D4ED8',
        accent2: '#B45309',
        surface: '#F3F4F6',
        border: '#D1D5DB',
        positive: '#047857',
        warning: '#B45309',
        negative: '#B91C1C',
      },
      fonts: { title: 'Georgia', body: 'Microsoft YaHei', latin: 'Arial', data: 'Consolas' },
      text: {
        title: { sizePt: 30, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 15, color: 'muted', font: 'body' },
        heading: { sizePt: 20, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 44, bold: true, color: 'accent1', font: 'title' },
        coverTitle: { sizePt: 48, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 18, color: 'muted', font: 'body' },
      },
      boxes: {
        stat: { fill: 'surface', padding: 16, gap: 8 },
        note: {
          fill: 'background',
          stroke: { color: 'border', widthPt: 0.75 },
          padding: 12,
          gap: 6,
        },
      },
      language: `Bloomberg/Economist style data publication: a tight multi-column grid carrying charts, tables, sidebars and pull-stats; use hairline rules and small source lines instead of boxed cards and shadows. Charts are the spine of the page: the layout wraps the visualization instead of double-boxing it; every data page states one takeaway in its title, one dominant chart/KPI, direct data labels, grey dashed comparison baselines, restrained single-hue chart colors (accent only on the key figure), and a muted source note. Left-align text, use serif headlines with clean sans data labels; no gradients, no gloss, no decorative symbols.${FRAME(36, 132)}`,
    }),
  },
  {
    id: 'editorial',
    label: '杂志编辑风',
    description: '衬线标题 × 无衬线正文、非对称分栏、发丝分隔线、拉出引语',
    style: style({
      colors: {
        background: '#F7F4EE',
        text: '#1C1917',
        muted: '#78716C',
        accent1: '#9F1239',
        accent2: '#1F2937',
        surface: '#EFEAE0',
        border: '#D6CFC2',
        positive: '#166534',
        warning: '#A16207',
        negative: '#991B1B',
      },
      fonts: { title: 'SimSun', body: 'Microsoft YaHei', latin: 'Georgia' },
      text: {
        title: { sizePt: 32, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 15, italic: true, color: 'muted', font: 'latin' },
        heading: { sizePt: 22, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 54, bold: true, color: 'accent1', font: 'latin' },
        coverTitle: { sizePt: 52, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 18, italic: true, color: 'muted', font: 'latin' },
      },
      boxes: { quote: { fill: 'surface', padding: 16, gap: 8 } },
      language: `Magazine editorial hierarchy: strong typographic proportion, asymmetric column splits (not mechanically even columns), a vertical hairline rule the content hangs from, a kicker/eyebrow above the title, pull quotes and a single restrained accent. Serif headline against clean sans body; mostly monochrome on a warm paper field; flat, no shadows except a genuinely floating element. Keep one oversized numeral/quote/headline as the page anchor.${FRAME(40, 140)}`,
    }),
  },
  {
    id: 'swiss-minimal',
    label: '瑞士极简',
    description: '严格模块网格、巨型几何面、大量留白、无装饰无渐变',
    style: style({
      colors: {
        background: '#FFFFFF',
        text: '#111111',
        muted: '#737373',
        accent1: '#DC2626',
        accent2: '#171717',
        surface: '#F5F5F5',
        border: '#E5E5E5',
        positive: '#15803D',
        warning: '#B45309',
        negative: '#B91C1C',
      },
      fonts: { title: 'Arial', body: 'Microsoft YaHei', latin: 'Arial' },
      text: {
        title: { sizePt: 34, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 15, color: 'muted', font: 'body' },
        heading: { sizePt: 24, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 72, bold: true, color: 'text', font: 'title' },
        coverTitle: { sizePt: 60, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 18, color: 'muted', font: 'body' },
      },
      boxes: {},
      language: `Strict Swiss-grid discipline: sharp square geometry, rigorous modular columns/rows, vast deliberate whitespace, wide margins; one oversized geometric plane (a full-height color column, giant disc, heavy bar) may zone the page. Single sans-serif family with regular/bold contrast, left-aligned flush text; near-zero decoration and no gradients or shadows (flat 2D planes only). Accent color appears as punctuation on one key element only. Few, large, exact.${FRAME(44, 144)}`,
    }),
  },
  {
    id: 'dark-tech',
    label: '深色科技',
    description: '深色背景、细网格与霓虹单色强调、数据/大标题视觉',
    style: style({
      colors: {
        background: '#0B1020',
        text: '#E5ECF5',
        muted: '#94A3B8',
        accent1: '#22D3EE',
        accent2: '#8B5CF6',
        surface: '#111A2E',
        border: '#24324D',
        positive: '#34D399',
        warning: '#FBBF24',
        negative: '#F87171',
      },
      fonts: { title: 'Microsoft YaHei', body: 'Microsoft YaHei', latin: 'Consolas' },
      text: {
        title: { sizePt: 32, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 15, color: 'muted', font: 'body' },
        heading: { sizePt: 22, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 54, bold: true, color: 'accent1', font: 'latin' },
        coverTitle: { sizePt: 50, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 18, color: 'muted', font: 'body' },
      },
      boxes: {
        card: {
          fill: 'surface',
          stroke: { color: 'border', widthPt: 0.75 },
          radius: 10,
          padding: 16,
          gap: 8,
        },
      },
      language: `Dark technology keynote: deep navy field with one neon accent; use thin luminous rules and faint geometric lines sparingly, never as noise. Big bold titles, data in monospace labels, high-contrast body. Cards are dark surfaces with fine borders, not rainbow glows. One glowing accent per page, content first; data pages use restrained single-hue charts with cyan for primary series and a grey baseline; source note in muted small text.${FRAME(36, 132)}`,
    }),
  },
  {
    id: 'blueprint',
    label: '蓝图/工程图',
    description: '工程网格底纹、细线框、精确标注、技术理性',
    style: style({
      colors: {
        background: '#F1F5F9',
        text: '#0F172A',
        muted: '#64748B',
        accent1: '#2563EB',
        accent2: '#0F766E',
        surface: '#E2E8F0',
        border: '#94A3B8',
        positive: '#15803D',
        warning: '#B45309',
        negative: '#B91C1C',
      },
      fonts: { title: 'Microsoft YaHei', body: 'Microsoft YaHei', latin: 'Consolas' },
      text: {
        title: { sizePt: 30, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 14, color: 'muted', font: 'latin' },
        heading: { sizePt: 20, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 44, bold: true, color: 'accent1', font: 'latin' },
        coverTitle: { sizePt: 44, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 17, color: 'muted', font: 'latin' },
      },
      boxes: {
        panel: { fill: 'background', stroke: { color: 'border', widthPt: 1 }, padding: 14, gap: 8 },
      },
      language: `Engineering blueprint: light drafting-paper field, thin precise rules, measured grid alignment, technical labels/annotations; use line work and dimension-like accents rather than decorative cards. Titles are compact bold sans, annotations in monospace labels. Flat (no shadows). Highlight one critical path/value with the blueprint accent; charts use thin strokes, clear axes, units and a source line.${FRAME(38, 136)}`,
    }),
  },
  {
    id: 'soft-rounded',
    label: '柔和圆角',
    description: '柔和浅色、圆角卡片、友好留白，适合培训与入门',
    style: style({
      colors: {
        background: '#FAF8FF',
        text: '#1F2937',
        muted: '#6B7280',
        accent1: '#7C3AED',
        accent2: '#EC4899',
        surface: '#FFFFFF',
        border: '#E5E7EB',
        positive: '#059669',
        warning: '#D97706',
        negative: '#DC2626',
      },
      fonts: { title: 'Microsoft YaHei', body: 'Microsoft YaHei', latin: 'Arial' },
      text: {
        title: { sizePt: 30, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 15, color: 'muted', font: 'body' },
        heading: { sizePt: 20, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 46, bold: true, color: 'accent1', font: 'latin' },
        coverTitle: { sizePt: 46, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 18, color: 'muted', font: 'body' },
      },
      boxes: {
        card: {
          fill: 'surface',
          stroke: { color: 'border', widthPt: 1 },
          radius: 16,
          padding: 18,
          gap: 10,
        },
        pill: { fill: 'surface', radius: 999, padding: 10, gap: 6 },
      },
      language: `Friendly approachable rounded style for training and onboarding: soft off-white field, white rounded cards with subtle borders (no heavy shadows, no rainbow), clear generous spacing, one friendly accent. Use cards only to group genuinely parallel items; vary layout with a big statement or illustration-friendly space. Readable bold titles, calm body text, data pages keep charts clean on plain surfaces with soft single-hue series and legible labels.${FRAME(40, 140)}`,
    }),
  },
  {
    id: 'paper-cut',
    label: '剪纸国风',
    description: '层叠纸感色块、传统配色、节日/文化叙事',
    style: style({
      colors: {
        background: '#FDF6E3',
        text: '#3F2B1E',
        muted: '#8A6F5A',
        accent1: '#C0392B',
        accent2: '#B7791F',
        surface: '#F4E4C8',
        border: '#D9B88F',
        positive: '#2F6F4E',
        warning: '#B7791F',
        negative: '#A93226',
      },
      fonts: { title: 'KaiTi', body: 'Microsoft YaHei', latin: 'Georgia' },
      text: {
        title: { sizePt: 32, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 15, color: 'muted', font: 'body' },
        heading: { sizePt: 22, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 48, bold: true, color: 'accent1', font: 'title' },
        coverTitle: { sizePt: 50, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 18, color: 'muted', font: 'body' },
      },
      boxes: {
        panel: { fill: 'surface', stroke: { color: 'border', widthPt: 0.75 }, padding: 16, gap: 8 },
      },
      language: `Warm paper-cut / traditional Chinese craft style: layered flat paper shapes with crisp silhouettes, auspicious warm red/gold/ink palette, a paper-like warm field; use one strong symbolic shape or layered band per page rather than many ornaments. KaiTi for titles with clean sans body; decorative cut-paper motifs may anchor corners but never cover content. Flat craft color blocks, no gradients/gloss; data pages use simple shapes and clear large numerals with traditional palette.${FRAME(40, 140)}`,
    }),
  },
  {
    id: 'glassmorphism',
    label: '玻璃拟态',
    description: '半透明磨砂面板、低饱和渐变底、高端发布会气质',
    style: style({
      colors: {
        background: '#EEF2FF',
        text: '#1E1B4B',
        muted: '#5B5D7A',
        accent1: '#6366F1',
        accent2: '#06B6D4',
        surface: '#FFFFFF',
        border: '#C7D2FE',
        positive: '#059669',
        warning: '#D97706',
        negative: '#DC2626',
      },
      fonts: { title: 'Microsoft YaHei', body: 'Microsoft YaHei', latin: 'Arial' },
      text: {
        title: { sizePt: 32, bold: true, color: 'text', font: 'title' },
        subtitle: { sizePt: 15, color: 'muted', font: 'body' },
        heading: { sizePt: 21, bold: true, color: 'text', font: 'title' },
        body: { sizePt: 14, color: 'text', font: 'body' },
        caption: { sizePt: 10, color: 'muted', font: 'latin' },
        number: { sizePt: 50, bold: true, color: 'accent1', font: 'latin' },
        coverTitle: { sizePt: 48, bold: true, color: 'text', font: 'title' },
        coverSubtitle: { sizePt: 18, color: 'muted', font: 'body' },
      },
      boxes: {
        glass: {
          fill: 'surface',
          stroke: { color: 'border', widthPt: 1 },
          radius: 18,
          padding: 18,
          gap: 10,
          shadow: { color: '#6366F120', x: 0, y: 8, blur: 20 },
        },
      },
      language: `Premium glassmorphism: soft light field with at most one subtle gradient orb/panel as backdrop; frosted white translucent panels with fine light borders and one soft shadow for genuinely floating elements. Keep text contrast strong (dark indigo text on light glass), avoid card walls — one hero panel, big statement or reveal layout per page. Accent indigo to cyan used sparingly; no rainbow, no heavy lens-flare decoration. Data pages sit charts on a plain frosted panel with crisp labels and a single-hue palette.${FRAME(40, 140)}`,
    }),
  },
]

export const STYLE_PRESETS: readonly StylePreset[] = PRESETS

const PRESET_BY_ID = new Map(PRESETS.map((p) => [p.id, p]))

export function stylePreset(id: string): StylePreset | undefined {
  return PRESET_BY_ID.get(id)
}

/** Canonical DeckStyle JSON text a page request can consume directly. */
export function stylePresetSkill(id: string): string | undefined {
  const preset = PRESET_BY_ID.get(id)
  return preset ? formatDeckStyle(preset.style) : undefined
}

/** Built-in preset list for tool output: id, label, description. */
export function stylePresetCatalog(): string {
  return PRESETS.map((p) => `${p.id} — ${p.label}: ${p.description}`).join('\n')
}

const PRESET_KEYWORDS: Array<{ id: string; re: RegExp }> = [
  {
    id: 'data-journalism',
    re: /报告|财务|市场|数据|统计|年度|季度|营收|增长|分析|调研|report|finance|market|data|annual|quarter|earnings|survey/i,
  },
  {
    id: 'dark-tech',
    re: /人工智能|AI\b|科技|发布会|产品发布|未来|互联网|芯片|机器人|startup|launch|technology|future|robotics/i,
  },
  {
    id: 'blueprint',
    re: /工程|架构|系统|技术方案|实施方案|设计图|blueprint|architecture|engineering|system design/i,
  },
  {
    id: 'paper-cut',
    re: /传统|文化|节日|非遗|国风|历史|民俗|春节|中秋|culture|festival|heritage|tradition/i,
  },
  {
    id: 'soft-rounded',
    re: /培训|教程|课件|入门|新人|团队|文化|教学|课程|training|tutorial|onboarding|course|lesson/i,
  },
  { id: 'glassmorphism', re: /高端|发布会|品牌|创新|premium|glass|keynote|award/i },
  {
    id: 'swiss-minimal',
    re: /设计|建筑|咨询|极简|作品|展览|minimal|design|architecture|consult|portfolio/i,
  },
]

/**
 * Deterministic preset choice for a request without a user-stated look: topic,
 * context and questionnaire wording pick the first matching preset; editorial
 * is the general fallback. A stated user look is left to the LLM style path.
 */
/** First preset whose topic keywords match, or undefined when the text does not name one. */
export function matchStylePreset(text: string): StylePreset | undefined {
  for (const entry of PRESET_KEYWORDS) {
    if (entry.re.test(text)) return PRESET_BY_ID.get(entry.id)
  }
  return undefined
}

/** Deterministic preset choice; editorial is the general fallback. */
export function selectStylePreset(text: string): StylePreset {
  return matchStylePreset(text) ?? PRESET_BY_ID.get('editorial')!
}
