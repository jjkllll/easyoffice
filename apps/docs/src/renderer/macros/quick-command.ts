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
]

function normalize(intent: string): string {
  let text = intent.trim().replace(/[。.!！]+$/g, '').trim()
  text = text.replace(/^(?:(?:请|麻烦|帮我|帮忙|给我|请你|麻烦你)\s*)+/g, '')
  text = text.replace(/^(?:把|将)\s*/g, '')
  return text.replace(/\s+/g, ' ').trim()
}

/** Whole-sentence title-size command, or null when any interpretation is needed. */
export function matchDocsQuickIntent(intent: string): QuickDocsCommand | null {
  const text = normalize(intent)
  if (!text) return null
  const rule = RULES.find((entry) => entry.pattern.test(text))
  return rule ? { skillId: rule.skillId, label: rule.label } : null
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
