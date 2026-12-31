/**
 * Deterministic Docs context planner. Chooses which document sections this
 * turn needs without calling a model; the same plan feeds buildDocContext and
 * the request-only context attached by AgentLoop's ephemeralContext mode.
 */

export interface DocsContextPlanInput {
  text: string
  hasSelection: boolean
  hasComments?: boolean
  hasHeaderFooter?: boolean
  hasPageSetup?: boolean
}

export interface DocsContextPlan {
  /** which document portion this turn targets */
  selectionTarget: boolean
  includeBlockList: boolean
  selectionMode: 'full' | 'summary' | 'none'
  includeComments: boolean
  includeHeaderFooter: boolean
  includePageSetup: boolean
  reason: string
}

const FORMAT_ONLY =
  /(?:加粗|粗体|斜体|下划线|删除线|字体|字号|颜色|对齐|居中|左对齐|右对齐|两端对齐|行距|段前|段后|缩进|项目符号|编号|行高|号字|\d+(?:\.\d+)?\s*(?:pt|磅))/i
const REWRITE =
  /(?:改写|重写|润色|精简|简化|简洁|简短|扩写|缩写|翻译|优化|调整措辞|换一种|重述|续写|生成|创作|写一|写个|写篇)/i
const QUESTION = /(?:什么|多少|为什么|怎么|如何|是否|有没有|哪|吗|[?？])/i
const WHOLE_DOC = /(?:全文|整篇|整个文档|全篇|所有段落|全部段落|整篇文档|整个文件|所有内容|全部内容)/i
const SELECTION_WORDS = /(?:选中|所选|这段|这句|这几段|选区|当前段落|这一?段|这一?句)/i
const BLOCK_REFERENCE =
  /(?:第\s*[0-9一二三四五六七八九十]+\s*(?:段|块)|标题|正文|表格|页眉|页脚|目录|全文|整篇|整个文档|全篇|所有段落|全部段落)/i
const COMMENTS = /(?:评论|批注|留言|comment)/i
const HF = /(?:页眉|页脚|header|footer)/i
const PAGE_SETUP = /(?:页面|页边距|纸张|横向|纵向|\bA4\b|\bA3\b|分节|分栏|水印|文本框|margin|page size)/i

export function planDocsContext(input: DocsContextPlanInput): DocsContextPlan {
  const text = input.text.trim()
  const hasSelection = input.hasSelection
  const wholeDoc = WHOLE_DOC.test(text)
  const selectionWords = SELECTION_WORDS.test(text)
  const mentionsComments = COMMENTS.test(text)
  const mentionsHf = HF.test(text)
  const mentionsPage = PAGE_SETUP.test(text)
  const rewrite = REWRITE.test(text)
  const explicitSelection = hasSelection && selectionWords
  const implicitSelectionTarget =
    hasSelection && !wholeDoc && !BLOCK_REFERENCE.test(text) && !QUESTION.test(text)
  const selectionTarget = explicitSelection || implicitSelectionTarget
  const formatOnly =
    selectionTarget && FORMAT_ONLY.test(text) && !rewrite && !QUESTION.test(text)
  const selectionMode: DocsContextPlan['selectionMode'] = selectionTarget
    ? formatOnly
      ? 'summary'
      : 'full'
    : 'none'
  return {
    selectionTarget,
    includeBlockList: !selectionTarget,
    selectionMode,
    includeComments: mentionsComments || (!selectionTarget && input.hasComments === true),
    includeHeaderFooter: mentionsHf || (!selectionTarget && input.hasHeaderFooter === true),
    includePageSetup: mentionsPage || (!selectionTarget && input.hasPageSetup === true),
    reason: selectionTarget
      ? formatOnly
        ? 'selection formatting: boundary summary only'
        : 'selection content: full selection, no whole-document index'
      : 'whole-document task: block index list requested',
  }
}
