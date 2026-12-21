import type { Editor } from '@tiptap/core'
import type { StyleParaProps, StyleRunProps, StyleUpsert } from '@easyoffice/docx-engine'
import type { AgentToolDef } from '../../shared/ipc'
import { PAPER_SIZES, resolvePageSetup, type AiPageSetupAccess } from './page-setup'
import type { AiHeaderFooterAccess } from './tools'
import { isBlankDocument, parseHtmlFragment, replaceBlockRange, type NumIds } from './protocol'

/** 内置 Word 模板（样式定义 + 页面设置 + 页眉页脚；不包含正文内容，内容由用户自己填）。 */
export type WordTemplatePage = {
  paper?: string
  width?: string | number
  height?: string | number
  orientation?: 'portrait' | 'landscape'
  margins?: Record<string, string | number>
}

export interface WordTemplateSpec {
  id: string
  name: string
  category: string
  description: string
  tags: string[]
  styleUpserts: StyleUpsert[]
  page?: WordTemplatePage
  header?: string
  footer?: string
  /** restricted HTML skeleton inserted automatically into an empty document (headings, placeholder lines, tables) */
  skeleton?: string
  builtIn?: boolean
  createdAt?: string
}

type P = StyleParaProps
type R = StyleRunProps

const BODY_FONT = { eastAsiaFont: '宋体', font: 'Times New Roman' }
const HEAD_FONT = { eastAsiaFont: '黑体', font: 'Arial' }
const PAGE_FOOTER = '第 {PAGE} 页 / 共 {NUMPAGES} 页'
const A4_MARGIN_254 = { top: '2.54cm', bottom: '2.54cm', left: '2.54cm', right: '2.54cm' }

function normalText(size = 24, p: P = {}, r: R = {}): StyleUpsert {
  return {
    styleId: 'Normal',
    pPr: {
      lineSpacing: 1.5,
      spaceAfterTwips: 0,
      firstLineTwips: size * 20,
      align: 'justify',
      ...p,
    },
    rPr: { ...BODY_FONT, sizeHalfPoints: size, ...r },
  }
}

function heading(level: 1 | 2 | 3, size: number, color: string, r: R = HEAD_FONT): StyleUpsert {
  return {
    styleId: `Heading${level}`,
    pPr: {
      outlineLevel: level,
      firstLineTwips: 0,
      keepNext: true,
      spaceBeforeTwips: level === 1 ? 360 : level === 2 ? 240 : 180,
      spaceAfterTwips: level === 1 ? 180 : level === 2 ? 120 : 60,
    },
    rPr: { ...r, sizeHalfPoints: size, bold: true, color },
  }
}

function titleStyle(size: number, color: string, r: R = HEAD_FONT): StyleUpsert {
  return {
    styleId: 'Title',
    pPr: { align: 'center', firstLineTwips: 0, spaceBeforeTwips: 0, spaceAfterTwips: 240 },
    rPr: { ...r, sizeHalfPoints: size, bold: true, color },
  }
}

function subtitleStyle(size = 28, color = '595959'): StyleUpsert {
  return {
    styleId: 'Subtitle',
    pPr: { align: 'center', firstLineTwips: 0, spaceAfterTwips: 360 },
    rPr: { eastAsiaFont: '楷体', font: 'Arial', sizeHalfPoints: size, color },
  }
}

function quoteStyle(color = '444444', size = 21): StyleUpsert {
  return {
    styleId: 'Quote',
    pPr: {
      indentLeftTwips: 480,
      indentRightTwips: 480,
      firstLineTwips: 0,
      spaceBeforeTwips: 120,
      spaceAfterTwips: 120,
    },
    rPr: { eastAsiaFont: '楷体', font: 'Times New Roman', sizeHalfPoints: size, color },
  }
}

function captionStyle(size = 18): StyleUpsert {
  return {
    styleId: 'Caption',
    pPr: { align: 'center', firstLineTwips: 0, spaceBeforeTwips: 60, spaceAfterTwips: 60 },
    rPr: { ...BODY_FONT, sizeHalfPoints: size, color: '595959' },
  }
}

function tableText(size = 21): StyleUpsert {
  return {
    styleId: 'TableGrid',
    type: 'table',
    builtIn: true,
    pPr: { lineSpacing: 1.15, spaceAfterTwips: 0, firstLineTwips: 0 },
    rPr: { ...BODY_FONT, sizeHalfPoints: size },
  }
}

function tpl(
  id: string,
  name: string,
  category: string,
  description: string,
  tags: string[],
  styleUpserts: StyleUpsert[],
  page: WordTemplatePage,
  header?: string,
  footer?: string,
): WordTemplateSpec {
  return {
    id,
    name,
    category,
    description,
    tags,
    styleUpserts,
    page,
    ...(header ? { header } : {}),
    ...(footer ? { footer } : {}),
    builtIn: true,
  }
}

const BUILTIN_TEMPLATE_LIST: WordTemplateSpec[] = [
  tpl(
    'business-report',
    '商务报告',
    '报告',
    '正式商务报告：深蓝主题标题、宋体正文、1.5 倍行距、页脚页码',
    ['商务', '报告', '中文'],
    [
      normalText(24, { firstLineTwips: 480 }),
      heading(1, 32, '1F3A5F'),
      heading(2, 28, '1F3A5F'),
      heading(3, 24, '333333'),
      titleStyle(44, '1F3A5F'),
      subtitleStyle(),
      quoteStyle(),
      captionStyle(),
      tableText(21),
    ],
    { paper: 'A4', orientation: 'portrait', margins: A4_MARGIN_254 },
    undefined,
    PAGE_FOOTER,
  ),
  tpl(
    'project-plan',
    '项目实施方案',
    '方案',
    '项目实施方案/计划书：分级标题、1.5 倍行距、页眉文档名与页脚页码',
    ['项目', '方案', '计划书'],
    [
      normalText(24, { firstLineTwips: 480 }),
      heading(1, 32, '1F4E79'),
      heading(2, 26, '1F4E79'),
      heading(3, 24, '404040'),
      titleStyle(44, '1F4E79'),
      subtitleStyle(),
      quoteStyle(),
      captionStyle(),
      tableText(21),
    ],
    { paper: 'A4', orientation: 'portrait', margins: A4_MARGIN_254 },
    '项目实施方案',
    PAGE_FOOTER,
  ),
  tpl(
    'contract',
    '合同 / 协议',
    '法务',
    '合同/协议：居中标题、黑体条款标题、宋体正文小四、首行缩进 2 字符、页脚页码',
    ['合同', '协议', '法务'],
    [
      normalText(24, { firstLineTwips: 480, lineSpacing: 1.5 }),
      heading(1, 28, '000000'),
      heading(2, 24, '000000'),
      heading(3, 24, '000000'),
      titleStyle(44, '000000', { eastAsiaFont: '宋体', font: 'Times New Roman' }),
      subtitleStyle(24, '333333'),
      quoteStyle('333333'),
      captionStyle(),
      tableText(21),
    ],
    { paper: 'A4', orientation: 'portrait', margins: A4_MARGIN_254 },
    undefined,
    PAGE_FOOTER,
  ),
  tpl(
    'academic-paper',
    '学术论文',
    '论文',
    '学术论文：黑体分级标题、宋体正文小四、1.5 倍行距、图题注、宽页边距',
    ['论文', '学术', '研究'],
    [
      normalText(24, { lineSpacing: 1.5, firstLineTwips: 480 }),
      heading(1, 32, '000000'),
      heading(2, 28, '000000'),
      heading(3, 24, '000000'),
      titleStyle(44, '000000'),
      subtitleStyle(24, '333333'),
      quoteStyle('333333'),
      captionStyle(21),
      tableText(21),
    ],
    {
      paper: 'A4',
      orientation: 'portrait',
      margins: { top: '2.54cm', bottom: '2.54cm', left: '3.17cm', right: '3.17cm' },
    },
    undefined,
    PAGE_FOOTER,
  ),
  tpl(
    'resume',
    '个人简历',
    '求职',
    '个人简历：醒目的姓名标题、紧凑段距、五号正文、无首行缩进',
    ['简历', '求职', 'CV'],
    [
      normalText(21, { lineSpacing: 1.25, spaceAfterTwips: 60, firstLineTwips: 0, align: 'left' }),
      heading(1, 28, '2367EC'),
      heading(2, 24, '2367EC'),
      heading(3, 21, '333333'),
      titleStyle(52, '111111'),
      subtitleStyle(24, '595959'),
      quoteStyle('444444', 20),
      captionStyle(18),
      tableText(20),
    ],
    {
      paper: 'A4',
      orientation: 'portrait',
      margins: { top: '2cm', bottom: '2cm', left: '2.2cm', right: '2.2cm' },
    },
  ),
  tpl(
    'meeting-minutes',
    '会议纪要',
    '办公',
    '会议纪要：居中标题、黑体小节标题、宋体正文小四、1.5 倍行距、页脚页码',
    ['会议', '纪要', '办公'],
    [
      normalText(24, { lineSpacing: 1.5, firstLineTwips: 480 }),
      heading(1, 28, '000000'),
      heading(2, 24, '000000'),
      heading(3, 24, '333333'),
      titleStyle(44, '000000'),
      subtitleStyle(24, '595959'),
      quoteStyle(),
      captionStyle(),
      tableText(20),
    ],
    { paper: 'A4', orientation: 'portrait', margins: A4_MARGIN_254 },
    undefined,
    PAGE_FOOTER,
  ),
  tpl(
    'gov-doc',
    '党政机关公文',
    '公文',
    '按 GB/T 9704：A4 版心 3.7/3.5/2.8/2.6cm，正文三号仿宋、28 磅行距、二号标题、黑体/楷体小标题',
    ['公文', '党政机关', 'GB/T 9704'],
    [
      {
        styleId: 'Normal',
        pPr: {
          lineFixed: { rule: 'exact', twips: 560 },
          spaceBeforeTwips: 0,
          spaceAfterTwips: 0,
          firstLineTwips: 640,
          align: 'justify',
        },
        rPr: { eastAsiaFont: '仿宋', font: 'Times New Roman', sizeHalfPoints: 32 },
      },
      {
        styleId: 'Title',
        pPr: {
          align: 'center',
          firstLineTwips: 0,
          spaceBeforeTwips: 0,
          spaceAfterTwips: 360,
          lineFixed: { rule: 'exact', twips: 640 },
        },
        rPr: {
          eastAsiaFont: '方正小标宋简体',
          font: 'Times New Roman',
          sizeHalfPoints: 44,
          color: '000000',
        },
      },
      {
        styleId: 'Heading1',
        pPr: {
          outlineLevel: 1,
          firstLineTwips: 640,
          keepNext: true,
          spaceBeforeTwips: 0,
          spaceAfterTwips: 0,
          lineFixed: { rule: 'exact', twips: 560 },
        },
        rPr: { eastAsiaFont: '黑体', font: 'Times New Roman', sizeHalfPoints: 32, color: '000000' },
      },
      {
        styleId: 'Heading2',
        pPr: {
          outlineLevel: 2,
          firstLineTwips: 640,
          keepNext: true,
          spaceBeforeTwips: 0,
          spaceAfterTwips: 0,
          lineFixed: { rule: 'exact', twips: 560 },
        },
        rPr: { eastAsiaFont: '楷体', font: 'Times New Roman', sizeHalfPoints: 32, color: '000000' },
      },
      {
        styleId: 'Heading3',
        pPr: {
          outlineLevel: 3,
          firstLineTwips: 640,
          keepNext: true,
          spaceBeforeTwips: 0,
          spaceAfterTwips: 0,
          lineFixed: { rule: 'exact', twips: 560 },
        },
        rPr: {
          eastAsiaFont: '仿宋',
          font: 'Times New Roman',
          sizeHalfPoints: 32,
          bold: true,
          color: '000000',
        },
      },
      subtitleStyle(28, '000000'),
      quoteStyle('000000', 32),
      captionStyle(24),
      tableText(24),
    ],
    {
      paper: 'A4',
      orientation: 'portrait',
      margins: { top: '3.7cm', bottom: '3.5cm', left: '2.8cm', right: '2.6cm' },
    },
    undefined,
    '— {PAGE} —',
  ),
  tpl(
    'weekly-report',
    '周报 / 月报',
    '报告',
    '周报/月报：紧凑标题、五号正文、1.25 倍行距、适合列表和 KPI 表格',
    ['周报', '月报', '汇报'],
    [
      normalText(21, { lineSpacing: 1.25, spaceAfterTwips: 60, firstLineTwips: 0, align: 'left' }),
      heading(1, 28, '1F3A5F'),
      heading(2, 24, '1F3A5F'),
      heading(3, 21, '333333'),
      titleStyle(36, '1F3A5F'),
      subtitleStyle(24, '595959'),
      quoteStyle(),
      captionStyle(18),
      tableText(20),
    ],
    {
      paper: 'A4',
      orientation: 'portrait',
      margins: { top: '2.2cm', bottom: '2.2cm', left: '2.4cm', right: '2.4cm' },
    },
    undefined,
    PAGE_FOOTER,
  ),
  tpl(
    'notice',
    '通知 / 公告',
    '公文',
    '通知/公告：二号黑体居中标题、宋体正文小四、1.5 倍行距、页脚页码',
    ['通知', '公告', '行政'],
    [
      normalText(24, { lineSpacing: 1.5, firstLineTwips: 480 }),
      heading(1, 28, '000000'),
      heading(2, 24, '000000'),
      heading(3, 24, '333333'),
      titleStyle(44, '000000'),
      subtitleStyle(24, '595959'),
      quoteStyle(),
      captionStyle(),
      tableText(21),
    ],
    { paper: 'A4', orientation: 'portrait', margins: A4_MARGIN_254 },
    undefined,
    PAGE_FOOTER,
  ),
  tpl(
    'training-manual',
    '求职 / 培训手册',
    '手册',
    '培训手册/求职指南：彩色章节标题、小四正文、1.4 倍行距、页脚页码',
    ['培训', '手册', '求职'],
    [
      normalText(24, { lineSpacing: 1.4, firstLineTwips: 0, align: 'left' }),
      heading(1, 32, '0E7C66'),
      heading(2, 28, '0E7C66'),
      heading(3, 24, '333333'),
      titleStyle(44, '0E7C66'),
      subtitleStyle(),
      quoteStyle(),
      captionStyle(),
      tableText(21),
    ],
    { paper: 'A4', orientation: 'portrait', margins: A4_MARGIN_254 },
    undefined,
    PAGE_FOOTER,
  ),
]

const SKELETON_HTML: Readonly<Record<string, string>> = {
  'business-report': [
    '<h1>报告标题</h1>',
    '<p>汇报部门 / 汇报人 / 日期</p>',
    '<h2>一、项目背景</h2>',
    '<p>在此填写项目背景。</p>',
    '<h2>二、目标与范围</h2>',
    '<p>在此填写目标与范围。</p>',
    '<h2>三、实施计划</h2>',
    '<table><thead><tr><th>阶段</th><th>时间</th><th>负责人</th><th>交付物</th></tr></thead><tbody><tr><td></td><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td><td></td></tr></tbody></table>',
    '<h2>四、预算与资源</h2>',
    '<p>在此填写预算与资源。</p>',
    '<h2>五、风险与应对</h2>',
    '<p>在此填写风险与应对。</p>',
    '<h2>六、结论</h2>',
    '<p>在此填写结论。</p>',
  ].join(''),
  'project-plan': [
    '<h1>项目实施方案</h1>',
    '<p>项目名称： / 编制单位： / 日期：</p>',
    '<h2>一、项目概述</h2>',
    '<p>在此填写项目背景、目标与范围。</p>',
    '<h2>二、需求分析</h2>',
    '<p>在此填写业务需求与约束。</p>',
    '<h2>三、技术方案</h2>',
    '<p>在此填写总体架构与实施路径。</p>',
    '<h2>四、实施计划</h2>',
    '<table><thead><tr><th>阶段</th><th>时间</th><th>负责人</th><th>交付物</th></tr></thead><tbody><tr><td></td><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td><td></td></tr></tbody></table>',
    '<h2>五、组织与分工</h2>',
    '<p>在此填写组织架构与职责分工。</p>',
    '<h2>六、风险与保障</h2>',
    '<p>在此填写风险与保障措施。</p>',
  ].join(''),
  contract: [
    '<h1>合同名称</h1>',
    '<p>甲方： / 乙方： / 签订日期：</p>',
    '<h2>第一条 合同标的</h2>',
    '<p>在此填写合同标的与范围。</p>',
    '<h2>第二条 合同金额与支付</h2>',
    '<p>在此填写金额、税费与支付方式。</p>',
    '<h2>第三条 双方权利义务</h2>',
    '<p>在此填写双方权利义务。</p>',
    '<h2>第四条 违约责任</h2>',
    '<p>在此填写违约责任。</p>',
    '<h2>第五条 其他</h2>',
    '<p>在此填写争议解决及其他约定。</p>',
    '<p>甲方（盖章）： 乙方（盖章）：</p>',
    '<p>代表签字： 代表签字：</p>',
  ].join(''),
  'academic-paper': [
    '<h1>论文题目</h1>',
    '<p>作者姓名 / 单位 / 日期</p>',
    '<p>摘要：在此填写摘要。</p>',
    '<p>关键词：在此填写关键词。</p>',
    '<h2>1 引言</h2>',
    '<p>在此填写研究背景与问题。</p>',
    '<h2>2 文献综述</h2>',
    '<p>在此填写相关研究综述。</p>',
    '<h2>3 研究方法</h2>',
    '<p>在此填写研究方法与数据来源。</p>',
    '<h2>4 结果与分析</h2>',
    '<p>在此填写研究结果与分析。</p>',
    '<h2>5 结论</h2>',
    '<p>在此填写研究结论。</p>',
    '<h2>参考文献</h2>',
    '<p>在此列出参考文献。</p>',
  ].join(''),
  resume: [
    '<h1>姓名</h1>',
    '<p>求职意向： / 电话： / 邮箱：</p>',
    '<h2>教育背景</h2>',
    '<p>学校 / 专业 / 时间</p>',
    '<h2>工作经历</h2>',
    '<p>公司 / 职位 / 时间 / 工作内容</p>',
    '<h2>项目经历</h2>',
    '<p>项目名称 / 角色 / 成果</p>',
    '<h2>技能证书</h2>',
    '<p>在此填写技能与证书。</p>',
    '<h2>自我评价</h2>',
    '<p>在此填写自我评价。</p>',
  ].join(''),
  'meeting-minutes': [
    '<h1>会议纪要</h1>',
    '<p>会议主题： / 时间： / 地点： / 主持人： / 记录人：</p>',
    '<table><thead><tr><th>参会人员</th><th>缺席人员</th></tr></thead><tbody><tr><td></td><td></td></tr></tbody></table>',
    '<h2>一、会议议题</h2>',
    '<p>在此填写会议议题。</p>',
    '<h2>二、讨论要点</h2>',
    '<p>在此填写讨论要点。</p>',
    '<h2>三、会议决议</h2>',
    '<p>在此填写会议决议。</p>',
    '<h2>四、行动项</h2>',
    '<table><thead><tr><th>事项</th><th>负责人</th><th>截止时间</th></tr></thead><tbody><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr></tbody></table>',
  ].join(''),
  'gov-doc': [
    '<h1>公文标题</h1>',
    '<p>发文字号：〔〕号</p>',
    '<p>主送机关：</p>',
    '<p>在此填写正文。</p>',
    '<h2>一、总体要求</h2>',
    '<p>在此填写总体要求。</p>',
    '<h2>二、主要任务</h2>',
    '<p>在此填写主要任务。</p>',
    '<h2>三、保障措施</h2>',
    '<p>在此填写保障措施。</p>',
    '<p>附件：</p>',
    '<p>发文机关</p>',
    '<p>成文日期</p>',
  ].join(''),
  'weekly-report': [
    '<h1>周报 / 月报</h1>',
    '<p>姓名： / 部门： / 周期：</p>',
    '<h2>一、本周完成</h2>',
    '<p>在此填写本周完成事项。</p>',
    '<h2>二、关键数据</h2>',
    '<table><thead><tr><th>指标</th><th>本周</th><th>上周</th><th>备注</th></tr></thead><tbody><tr><td></td><td></td><td></td><td></td></tr></tbody></table>',
    '<h2>三、问题与风险</h2>',
    '<p>在此填写问题与风险。</p>',
    '<h2>四、下周计划</h2>',
    '<p>在此填写下周计划。</p>',
  ].join(''),
  notice: [
    '<h1>通知标题</h1>',
    '<p>各部门 / 各位同事：</p>',
    '<p>在此填写通知正文。</p>',
    '<h2>一、事项安排</h2>',
    '<p>在此填写事项安排。</p>',
    '<h2>二、工作要求</h2>',
    '<p>在此填写工作要求。</p>',
    '<p>发布单位</p>',
    '<p>成文日期</p>',
  ].join(''),
  'training-manual': [
    '<h1>手册标题</h1>',
    '<p>适用对象： / 版本： / 日期：</p>',
    '<h2>第一章 概述</h2>',
    '<p>在此填写手册概述。</p>',
    '<h2>第二章 基础知识</h2>',
    '<p>在此填写基础知识。</p>',
    '<h2>第三章 操作步骤</h2>',
    '<p>在此填写操作步骤。</p>',
    '<h2>第四章 常见问题</h2>',
    '<p>在此填写常见问题。</p>',
    '<h2>第五章 附录</h2>',
    '<p>在此填写附录内容。</p>',
  ].join(''),
}

export const BUILTIN_WORD_TEMPLATES: readonly WordTemplateSpec[] = BUILTIN_TEMPLATE_LIST.map(
  (t) => ({
    ...t,
    ...(SKELETON_HTML[t.id] ? { skeleton: SKELETON_HTML[t.id] } : {}),
  }),
)

// ---------- 我的模板（仅本机 localStorage，不上传、不分享） ----------

const CUSTOM_TEMPLATES_KEY = 'aidocs.wordTemplates.v1'

function readStore(): WordTemplateSpec[] {
  try {
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_KEY)
    if (!raw) return []
    const list = JSON.parse(raw) as unknown
    if (!Array.isArray(list)) return []
    return list.filter((item): item is WordTemplateSpec => {
      const t = item as Partial<WordTemplateSpec> | null
      return Boolean(t && typeof t.id === 'string' && typeof t.name === 'string')
    })
  } catch {
    return []
  }
}

function writeStore(list: WordTemplateSpec[]): boolean {
  try {
    localStorage.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

export function customWordTemplates(): WordTemplateSpec[] {
  return readStore()
}

export function allWordTemplates(): WordTemplateSpec[] {
  return [...BUILTIN_WORD_TEMPLATES, ...readStore()]
}

export function findWordTemplate(ref: string): WordTemplateSpec | undefined {
  const key = ref.trim().toLowerCase()
  if (!key) return undefined
  const all = allWordTemplates()
  return (
    all.find((t) => t.id.toLowerCase() === key) ??
    all.find((t) => t.name.trim().toLowerCase() === key)
  )
}

export function saveCustomWordTemplate(spec: WordTemplateSpec): WordTemplateSpec | null {
  const list = readStore()
  const existing = list.find((t) => t.name === spec.name || t.id === spec.id)
  const saved: WordTemplateSpec = {
    ...spec,
    id: existing?.id ?? spec.id,
    createdAt: new Date().toISOString(),
  }
  delete saved.builtIn
  const next = existing ? list.map((t) => (t.id === existing.id ? saved : t)) : [...list, saved]
  return writeStore(next) ? saved : null
}

export function deleteCustomWordTemplate(id: string): boolean {
  const list = readStore()
  const next = list.filter((t) => t.id !== id)
  if (next.length === list.length) return false
  return writeStore(next)
}

function newCustomId(): string {
  return `my-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

// ---------- 对话工具 ----------

export const LIST_TEMPLATES_TOOL: AgentToolDef = {
  name: 'list_templates',
  description:
    'List the available Word layout templates: built-in templates (商务报告、项目实施方案、合同/协议、学术论文、个人简历、会议纪要、党政机关公文、周报/月报、通知/公告、求职/培训手册) and the templates the user saved on this machine (我的模板). Each line gives id, name, category, tags, style count and description. Call this before apply_template.',
  inputSchema: { type: 'object', properties: {}, required: [] },
}

export const APPLY_TEMPLATE_TOOL: AgentToolDef = {
  name: 'apply_template',
  description:
    'Apply a template to the CURRENT document: its style definitions (Normal / Heading1-3 / Title / Subtitle / Quote / Caption / TableGrid etc.), page setup (paper, orientation, margins) and header/footer. If the document is EMPTY, the template skeleton (headings, placeholder lines and tables for the user to fill in) is also inserted automatically; existing document content is never overwritten or replaced. Pass templateId from list_templates (id or exact name). For a custom style, use define_style / apply_ops / set_page_setup / set_header_footer and then save_template.',
  inputSchema: {
    type: 'object',
    properties: {
      templateId: {
        type: 'string',
        description: 'template id (or exact template name) from list_templates',
      },
    },
    required: ['templateId'],
  },
}

export const SAVE_TEMPLATE_TOOL: AgentToolDef = {
  name: 'save_template',
  description:
    'Save the CURRENT document style definitions (pending define_style / applyStyle op changes), page setup and header/footer as one of the user templates in 我的模板 on this machine only (no upload, no sharing). Use after building a custom style. Saving with an existing name replaces that template. Body content is not stored in the template.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'template name, 1-40 characters' },
      description: { type: 'string', description: 'one-line description of the style' },
      category: { type: 'string', description: 'category label, e.g. 报告 / 公文 / 简历' },
      tags: { type: 'array', items: { type: 'string' }, description: 'optional tags' },
    },
    required: ['name'],
  },
}

const TOOL_SUFFIX_STYLE_IDS =
  'Normal, Title, Subtitle, Heading1, Heading2, Heading3, Quote, Caption, TableGrid'

export function listTemplatesText(): string {
  const all = allWordTemplates()
  if (all.length === 0) return 'No templates are available.'
  const lines = all.map((t) => {
    const source = t.builtIn ? 'builtin' : 'my'
    const page = t.page
      ? `page ${t.page.paper ?? 'custom'} ${t.page.orientation ?? 'portrait'}`
      : ''
    const tags = t.tags && t.tags.length ? t.tags.join(', ') : '-'
    return `- ${t.id} | ${t.name} | ${t.category} | ${source} | ${t.styleUpserts.length} styles | tags: ${tags} | ${t.description}${page ? ` | ${page}` : ''}${t.skeleton ? ' | has skeleton' : ''}`
  })
  return [
    `${all.length} templates (builtin + my templates). Apply one with apply_template { templateId }.`,
    ...lines,
    'To create your own: edit the document style with define_style / apply_ops / set_page_setup / set_header_footer, then call save_template { name, description? }.',
  ].join('\n')
}

export interface TemplateToolContext {
  styles?: {
    list?: () => { styleId: string }[]
    upsert(up: StyleUpsert): string | null
    exportUpserts?: () => StyleUpsert[]
  }
  pageSetup?: AiPageSetupAccess
  hf?: AiHeaderFooterAccess
  editor?: Editor
  numIds?: NumIds
}

export function applyWordTemplateToDoc(
  ref: string,
  ctx: TemplateToolContext,
): { ok: boolean; output: string; mutated?: boolean } {
  const tpl = findWordTemplate(ref)
  if (!tpl) {
    const ids = allWordTemplates()
      .map((t) => `${t.id}(${t.name})`)
      .join(', ')
    return { ok: false, output: `Unknown template ${ref}. Available: ${ids}` }
  }
  const lines: string[] = []
  const problems: string[] = []
  if (tpl.styleUpserts.length > 0) {
    if (!ctx.styles) {
      problems.push('style definitions are not available in this context')
    } else {
      let applied = 0
      for (const up of tpl.styleUpserts) {
        const err = ctx.styles.upsert(up)
        if (err) problems.push(`${up.styleId}: ${err}`)
        else applied++
      }
      lines.push(
        `Applied ${applied}/${tpl.styleUpserts.length} style definitions (${TOOL_SUFFIX_STYLE_IDS}). Paragraphs using those styles update automatically.`,
      )
    }
  }
  if (tpl.page) {
    if (!ctx.pageSetup) {
      problems.push('page setup is not available in this context')
    } else {
      let done = 0
      for (const s of ctx.pageSetup.list()) {
        const current = ctx.pageSetup.current(s.index)
        if (!current) continue
        const resolved = resolvePageSetup(tpl.page as never, current)
        if ('error' in resolved) {
          problems.push(`section ${s.index}: ${resolved.error}`)
          continue
        }
        const err = ctx.pageSetup.set(s.index, resolved)
        if (err) problems.push(`section ${s.index}: ${err}`)
        else done++
      }
      if (done > 0) lines.push(`Page setup applied to ${done} section(s).`)
    }
  }
  if (tpl.header) {
    if (!ctx.hf) problems.push('headers and footers are not available in this context')
    else {
      const err = ctx.hf.set('header', 'default', tpl.header)
      if (err) problems.push(`header: ${err}`)
      else lines.push(`Header set to ${tpl.header}.`)
    }
  }
  if (tpl.footer) {
    if (!ctx.hf) problems.push('headers and footers are not available in this context')
    else {
      const err = ctx.hf.set('footer', 'default', tpl.footer)
      if (err) problems.push(`footer: ${err}`)
      else lines.push(`Footer set to ${tpl.footer}.`)
    }
  }
  let skeletonInserted = false
  if (tpl.skeleton) {
    if (!ctx.editor) {
      problems.push('template skeleton not inserted: editor is not available in this context')
    } else if (!isBlankDocument(ctx.editor)) {
      problems.push(
        'template skeleton not inserted: the document already has content (existing text was kept; the skeleton is only added to an empty document)',
      )
    } else {
      try {
        const nodes = parseHtmlFragment(tpl.skeleton, ctx.numIds ?? { bullet: null, ordered: null })
        if (nodes.length === 0) {
          problems.push('template skeleton produced no content blocks')
        } else {
          replaceBlockRange(ctx.editor, 0, ctx.editor.state.doc.childCount - 1, nodes)
          skeletonInserted = true
          lines.push(
            `Inserted the template skeleton (${nodes.length} blocks: headings, placeholder lines and tables) into the empty document. Replace the placeholder text with your own content.`,
          )
        }
      } catch (e) {
        problems.push(`template skeleton: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
  if (lines.length === 0)
    return { ok: false, output: `Could not apply template ${tpl.name}: ${problems.join('; ')}` }
  return {
    ok: true,
    mutated: skeletonInserted,
    output: [
      `Applied template ${tpl.name} (${tpl.id}) to the current document.`,
      ...lines,
      ...(problems.length ? [`Notes: ${problems.join('; ')}`] : []),
      'Tell the user which styles, page setup, header/footer and skeleton blocks changed; existing text (if any) now uses these styles and they can continue typing with them.',
    ].join('\n'),
  }
}

function knownPaperName(paper: string): boolean {
  return PAPER_SIZES.some((p) => p.name.toLowerCase() === paper.toLowerCase())
}

export function saveCurrentDocAsTemplate(
  input: Record<string, unknown>,
  ctx: TemplateToolContext,
): { ok: boolean; output: string } {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) return { ok: false, output: 'name is required' }
  if (name.length > 40) return { ok: false, output: 'name must be at most 40 characters' }
  const description =
    typeof input.description === 'string' ? input.description.trim().slice(0, 200) : ''
  const category =
    typeof input.category === 'string' ? input.category.trim().slice(0, 20) : '我的模板'
  const tags = Array.isArray(input.tags)
    ? input.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).slice(0, 8)
    : []
  const styleUpserts = (ctx.styles?.exportUpserts?.() ?? []).filter((u) => !u.remove)
  const section = ctx.pageSetup?.list()[0]
  const page: WordTemplatePage | undefined = section
    ? {
        orientation: section.orientation,
        ...(knownPaperName(section.paper)
          ? { paper: section.paper }
          : { width: section.width, height: section.height }),
        margins: {
          top: section.margins.top,
          right: section.margins.right,
          bottom: section.margins.bottom,
          left: section.margins.left,
        },
      }
    : undefined
  const hfState = ctx.hf?.read()
  const header = hfState?.header?.trim() || undefined
  const footer = hfState?.footer?.trim() || undefined
  if (styleUpserts.length === 0 && !page && !header && !footer) {
    return {
      ok: false,
      output:
        'Nothing to save: no pending style changes, page setup or header/footer yet. Build a style with define_style / set_page_setup / set_header_footer first.',
    }
  }
  const saved = saveCustomWordTemplate({
    id: newCustomId(),
    name,
    category: category || '我的模板',
    description: description || '我的模板',
    tags: tags.length ? tags : ['我的模板'],
    styleUpserts,
    ...(page ? { page } : {}),
    ...(header ? { header } : {}),
    ...(footer ? { footer } : {}),
  })
  if (!saved)
    return { ok: false, output: 'Could not save template (local storage is unavailable or full)' }
  return {
    ok: true,
    output: `Saved template ${saved.name} (${saved.id}) to 我的模板 on this machine: ${styleUpserts.length} style(s)${page ? ', page setup' : ''}${header ? ', header' : ''}${footer ? ', footer' : ''}. Apply it later with apply_template { templateId: ${saved.id} }. It is stored locally only and is not shared.`,
  }
}
