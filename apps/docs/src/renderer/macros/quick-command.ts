/**
 * Narrow, zero-model quick commands for Docs. Only whole-sentence, unambiguous
 * title size/style/font/color requests qualify: the result is resolved by the
 * same deterministic parameter code the decision route uses, so no LLM is
 * involved end to end.
 *
 * Keep this list deliberately small. Any wording that needs interpretation, a
 * choice between skills, or extra clauses falls through to the normal route.
 */
import { FONT_NAMES, type DocsSkillId } from './skill-params'

export interface QuickDocsCommand {
  skillId: DocsSkillId
  label: string
  /** original clause for a batched two-command quick request */
  intent?: string
}

const TITLE =
  '(?:文档|文章)?(?:的)?(?:[一二三四五六1-7]\\s*级)?标题(?:的)?(?:字号|文字)?'
const TITLE_PLAIN = '(?:文档|文章)?(?:的)?(?:[一二三四五六1-7]\\s*级)?标题'
const RELATIVE = '(?:放大|变大|增大|改大|调大|缩小|变小|减小|改小|调小)'
const AMOUNT =
  '(?:一点|一些|一下|一档|一号|两号|三号|两档|三档|很多|明显|大幅)'
const SIZE_TOKEN =
  '(?:初号|小初|一号|小一|二号|小二|三号|小三|四号|小四|五号|小五|六号|小六|\\d+(?:\\.\\d+)?\\s*(?:pt|磅|号字?))'
const TEXT_STYLE = '(?:加粗|粗体|斜体|下划线|删除线)'
const REMOVE = '(?:取消|去掉|不要|清除)'
const COLOR =
  '(?:深蓝|浅蓝|深绿|浅绿|红色|红|蓝色|蓝|绿色|绿|黄色|黄|橙色|橙|紫色|紫|粉色|粉|灰色|灰|黑色|黑|白色|白)'
const FONT_TOKEN = `(?:${FONT_NAMES.join('|')})`
const SELECTION =
  '(?:(?:选中|所选)(?:的)?(?:文字|内容|文本)|(?:这段|这几段)(?:文字|内容)?)'

const RULES: ReadonlyArray<{ skillId: DocsSkillId; label: string; pattern: RegExp }> = [
  {
    skillId: 'docs.set-size',
    label: '设置字号',
    // 标题放大一档 / 把标题的字号调大一点 / 标题大一号
    pattern: new RegExp(
      `^${TITLE}\\s*(?:再)?(?:${RELATIVE})\\s*(?:${AMOUNT})?$`,
    ),
  },
  {
    skillId: 'docs.set-size',
    label: '设置字号',
    pattern: new RegExp(`^${TITLE}\\s*(?:再)?(?:大|小)${AMOUNT}$`),
  },
  {
    skillId: 'docs.set-size',
    label: '设置字号',
    // 放大标题 / 放大文档标题一档
    pattern: new RegExp(
      `^(?:再)?${RELATIVE}\\s*(?:一下)?\\s*${TITLE}\\s*(?:${AMOUNT})?$`,
    ),
  },
  {
    skillId: 'docs.set-size',
    label: '设置字号',
    // 标题改成三号 / 文档标题字号设为 20 磅
    pattern: new RegExp(
      `^${TITLE}\\s*(?:再)?(?:改成|改为|设为|设置成|设置为|调整成|调整到|调成|调到|变成)\\s*${SIZE_TOKEN}$`,
    ),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    // 标题加粗 / 标题改成斜体
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:样式)?\\s*(?:改成|改为|设为|变成)?\\s*${TEXT_STYLE}$`,
    ),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    // 标题取消加粗
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?${REMOVE}\\s*${TEXT_STYLE}$`,
    ),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    // 加粗标题 / 斜体一级标题
    pattern: new RegExp(`^${TEXT_STYLE}\\s*${TITLE_PLAIN}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    // 取消加粗标题
    pattern: new RegExp(`^${REMOVE}\\s*${TEXT_STYLE}\\s*${TITLE_PLAIN}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    // 取消标题加粗 / 去掉标题斜体
    pattern: new RegExp(`^${REMOVE}\\s*${TITLE_PLAIN}\\s*${TEXT_STYLE}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    // 标题改成红色 / 标题字体颜色设为蓝色
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:文字|字体)?\\s*(?:颜色)?\\s*(?:改成|改为|设为|设置成|设置为|调成|变成)\\s*${COLOR}$`,
    ),
  },
  {
    skillId: 'docs.set-font',
    label: '设置字体',
    // 标题改成黑体 / 标题字体换成宋体 / 标题用黑体
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:字体)?\\s*(?:改成|改为|设为|设置成|设置为|换成|用)\\s*${FONT_TOKEN}$`,
    ),
  },
  {
    skillId: 'docs.set-alignment',
    label: '设置对齐方式',
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:段落|文字)?\\s*(?:设为|设置成|设置为|改为|改成|调整为|调整到)?\\s*(?:左对齐|居中|中间对齐|右对齐|两端对齐|分散对齐)$`,
    ),
  },
  {
    skillId: 'docs.set-alignment',
    label: '设置对齐方式',
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:段落|文字)?\\s*(?:${REMOVE}\\s*(?:居中|中间对齐|右对齐|两端对齐|分散对齐|对齐)(?:方式)?|(?:恢复|改回)(?:为)?默认(?:对齐)?)$`,
    ),
  },
  {
    skillId: 'docs.set-indent',
    label: '设置段落缩进',
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:段落|正文)?\\s*(?:首行缩进|左缩进|右缩进)\\s*(?:为|设为|设置成|设置|改成|调整成|调整到)?\\s*\\d+(?:\\.\\d+)?\\s*(?:字符|厘米|毫米|磅|pt|cm|mm)?$`,
      'i',
    ),
  },
  {
    skillId: 'docs.set-indent',
    label: '设置段落缩进',
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:段落|正文)?\\s*${REMOVE}\\s*(?:首行缩进|左缩进|右缩进)$`,
    ),
  },
  {
    skillId: 'docs.set-alignment',
    label: '设置对齐方式',
    pattern: new RegExp(
      `^${REMOVE}\\s*${TITLE_PLAIN}\\s*(?:的)?(?:段落|文字)?\\s*(?:居中|中间对齐|右对齐|两端对齐|分散对齐|对齐)(?:方式)?$`,
    ),
  },
  {
    skillId: 'docs.set-indent',
    label: '设置段落缩进',
    pattern: new RegExp(
      `^${REMOVE}\\s*${TITLE_PLAIN}\\s*(?:的)?(?:段落|正文)?\\s*(?:首行缩进|左缩进|右缩进)$`,
    ),
  },
  {
    skillId: 'docs.set-list',
    label: '转换列表',
    pattern: new RegExp(
      `^${TITLE_PLAIN}\\s*(?:的)?(?:段落|正文)?\\s*(?:改成|改为|设为|设置为|转换成|转换为|变成)\\s*(?:项目符号|无序列表|编号|有序列表)(?:列表)?$`,
    ),
  },
  {
    skillId: 'docs.set-heading-level',
    label: '修改标题级别',
    pattern:
      /^(?:[一二三四五六1-6]\s*级)?标题\s*(?:改成|改为|设为|调整成|调整到|变成|降为|升为|降到|升到)\s*[一二三四五六1-6]\s*级(?:标题)?$/,
  },
]

/** Selection-only formatting rules; only tried when the editor actually has a selection. */
const SELECTION_RULES: ReadonlyArray<{ skillId: DocsSkillId; label: string; pattern: RegExp }> = [
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    pattern: new RegExp(`^${SELECTION}\\s*(?:的)?(?:样式)?\\s*(?:改成|改为|设为|变成)?\\s*${TEXT_STYLE}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    pattern: new RegExp(`^${SELECTION}\\s*(?:的)?${REMOVE}\\s*${TEXT_STYLE}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    pattern: new RegExp(`^${REMOVE}\\s*${SELECTION}\\s*(?:的)?\\s*${TEXT_STYLE}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    pattern: new RegExp(`^${TEXT_STYLE}\\s*${SELECTION}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    pattern: new RegExp(`^${REMOVE}\\s*${TEXT_STYLE}\\s*${SELECTION}$`),
  },
  {
    skillId: 'docs.text.format',
    label: '设置文字样式',
    pattern: new RegExp(`^${SELECTION}\\s*(?:的)?(?:文字|字体)?(?:颜色)?\\s*(?:改成|改为|设为|设置成|设置为|调成|变成)\\s*${COLOR}$`),
  },
  {
    skillId: 'docs.set-size',
    label: '设置字号',
    pattern: new RegExp(`^${SELECTION}\\s*(?:的)?(?:字号|文字)?\\s*(?:改成|改为|设为|设置成|设置为|调整成|调整到|调成|调到|变成)\\s*${SIZE_TOKEN}$`),
  },
  {
    skillId: 'docs.set-font',
    label: '设置字体',
    pattern: new RegExp(`^${SELECTION}\\s*(?:的)?(?:字体)?\\s*(?:改成|改为|设为|设置成|设置为|换成|用)\\s*${FONT_TOKEN}$`),
  },
]

function normalize(intent: string): string {
  let text = intent.trim().replace(/[。.!！]+$/g, '').trim()
  text = text.replace(/^(?:(?:请|麻烦|帮我|帮忙|给我|请你|麻烦你)\s*)+/g, '')
  text = text.replace(/^(?:(?:先|然后|接着|再|并且|同时)\s*)+/g, '')
  text = text.replace(/^(?:把|将)\s*/g, '')
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Map collection targets to the legacy "标题" placeholder only for the
 * whole-sentence matcher. Execution still receives the original intent, so
 * resolveTarget chooses the real collection (all subheadings, all headings,
 * body paragraphs, or the whole document).
 */
function canonicalizeTargets(text: string): string {
  return text
    .replace(/(?:所有|全部|各级|各|每[一]?[个]?)?(?:的)?小标题(?:的)?/g, '标题')
    .replace(
      /(?:所有|全部|各级|各|每[一]?[个]?)(?:的)?([一二三四五六1-6]\s*级)?标题(?:的)?/g,
      (_match, level: string | undefined) => (level ? `${level.trim()}标题` : '标题'),
    )
    .replace(/(?:所有|全部|各级|各|每[一]?[个]?)(?:的)?(?:正文|普通段落)(?:的)?/g, '标题')
    .replace(/(?:所有|全部|各级|各|每[一]?[个]?)(?:的)?段落(?:的)?/g, '标题')
    .replace(/全文|整篇(?:文档)?|整个文档|所有内容|全部内容/g, '标题')
}

function matchRule(text: string): QuickDocsCommand | null {
  const rule = RULES.find((entry) => entry.pattern.test(text))
  return rule ? { skillId: rule.skillId, label: rule.label } : null
}

const STYLE_ACTION_ONLY =
  /^(?:取消|去掉|清除|不要|不加|加|改成|改为|设为|设置成|设置为|调成|变成|并|且|同时|和|再|的|文字|字体|颜色|样式|加粗|粗体|斜体|下划线|删除线|深蓝|浅蓝|红色|红|蓝色|蓝|绿色|绿|黄色|黄|橙色|橙|紫色|紫|粉色|粉|灰色|灰|黑色|黑|白色|白|#[0-9a-fA-F]{3,6})+$/i

function matchCombinedStyle(
  canonical: string,
  hasSelection: boolean,
): QuickDocsCommand | null {
  let rest = canonical
  let hasTarget = false
  if (rest.includes('标题')) {
    rest = rest.replace(/标题/g, '')
    hasTarget = true
  }
  if (hasSelection) {
    const selection = rest.match(
      /(?:选中的|所选|这段|这几段|选区)(?:的)?(?:文字|内容|文本)?(?:的)?/,
    )
    if (selection) {
      rest = rest.replace(selection[0], '')
      hasTarget = true
    }
  }
  if (!hasTarget) return null
  const action = rest.replace(/\s+/g, '')
  if (!action || !STYLE_ACTION_ONLY.test(action)) return null
  return { skillId: 'docs.text.format', label: '设置文字样式' }
}

/** Whole-sentence title-size command, or null when any interpretation is needed. */
export function matchDocsQuickIntent(
  intent: string,
  options: { hasSelection?: boolean } = {},
): QuickDocsCommand | null {
  const text = normalize(intent)
  if (!text) return null
  const direct = matchRule(text)
  if (direct) return direct
  if (options.hasSelection === true) {
    const selectionRule = SELECTION_RULES.find((entry) => entry.pattern.test(text))
    if (selectionRule) return { skillId: selectionRule.skillId, label: selectionRule.label }
  }
  const canonical = canonicalizeTargets(text)
  if (canonical !== text) {
    const matched = matchRule(canonical)
    if (matched) return matched
  }
  const combined = matchCombinedStyle(canonical, options.hasSelection === true)
  if (combined) return combined
  return null
}

/**
 * One simple command, or two separate simple clauses joined by a comma,
 * semicolon, "then" or "再". Never returns more than two commands.
 */
export function matchDocsQuickCommands(
  intent: string,
  options: { hasSelection?: boolean } = {},
): QuickDocsCommand[] {
  const single = matchDocsQuickIntent(intent, options)
  if (single) return [single]
  const normalized = normalize(intent)
  if (!normalized) return []
  const parts = normalized
    .split(/(?:[,，;；]|然后|接着|再(?=(?:把|将|取消|去掉|清除|加粗|斜体|改成|改为|设为|设置|放大|缩小|所有|全部|各级|[一二三四五六]|标题|正文)))/i)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length !== 2) return []
  const first = matchDocsQuickIntent(parts[0]!, options)
  const second = matchDocsQuickIntent(parts[1]!, options)
  if (!first || !second) return []
  return [
    { ...first, intent: parts[0]! },
    { ...second, intent: parts[1]! },
  ]
}

/** Conservative gate for trying one tiny LLM route after the local route failed. */
export function looksLikeSimpleDocsCommand(intent: string): boolean {
  const text = intent.trim()
  if (!text || text.length > 48) return false
  if (/[?？]/.test(text)) return false
  if (/(然后|接着|同时|顺便|另外|并且|以及|再把|再帮|后|和|与|及|、|%|百分之|[。;；\n])/.test(text)) {
    return false
  }
  if (
    /(为什么|怎么|如何|是否|能不能|可以吗|解释|介绍|总结|分析|比较|对比|评价|建议|讨论|翻译|润色|扩写|缩写|续写|写一|写个|写一篇|生成|创作|制作|设计|讲一下|说说|告诉我|有没有)/.test(
      text,
    )
  ) {
    return false
  }
  return /(放大|缩小|变大|变小|改大|改小|调大|调小|加粗|斜体|下划线|删除线|颜色|字体|字号|行距|替换|查找|套用|样式|标题|正文|选中|改成|改为|设为|调整|删除|插入)/.test(
    text,
  )
}
