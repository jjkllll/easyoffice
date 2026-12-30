/**
 * Structured prompt planning answered by the decision model in the same
 * /v1/systemone call as skill routing. The model returns a bounded mode and
 * two yes/no needs; the app maps them onto a PromptPlan and never takes prompt
 * text from the model.
 */
import type { SystemOneAnswer, SystemOneQuestion } from './systemone'

export type PromptMode = 'chat' | 'ask' | 'analyze' | 'edit' | 'action'

export interface PromptPlan {
  mode: PromptMode
  /** include the application/skill operating rules in the system prompt */
  includeAppPrompt: boolean
  /** attach the live interface context (document outline, selection, ...) to the turn */
  includeContext: boolean
  /** confidence of the mode answer (0..1) */
  confidence: number
}

export const PROMPT_PLAN_MODES: readonly PromptMode[] = ['chat', 'ask', 'analyze', 'edit', 'action']

/** Questions sent alongside the skill question; one decision call answers both. */
export function buildPromptPlanQuestions(): Record<string, SystemOneQuestion> {
  return {
    mode: {
      type: 'choice',
      instructions: '用户这条消息属于哪一类？选择最匹配的一项。',
      criteria: {
        chat: '闲聊、问候、感谢或与当前工作无关的日常对话，不操作软件',
        ask: '询问知识、解释概念、讨论或寻求建议，不需要读取或修改当前界面内容',
        analyze: '要求分析、总结、检查或评价当前文档、表格、幻灯片、图片或选区等内容',
        edit: '要求修改、调整、改写或润色当前文档、表格、幻灯片、图片或选区等内容',
        action: '要求执行软件操作、调用工具、生成新内容、搜索、运行命令或处理文件',
      },
    },
    needAppPrompt: {
      type: 'noul',
      instructions:
        '处理这条消息是否需要该应用的操作规范（如工具用法、文档/表格/幻灯片格式和编辑规则）？',
    },
    needContext: {
      type: 'noul',
      instructions: '回答这条消息是否需要读取当前文档、表格、幻灯片、图片或选区等界面内容？',
    },
  }
}

/** Map the bounded answers onto a plan; unknown/missing answers yield null. */
export function readPromptPlan(
  answers: Record<string, Partial<SystemOneAnswer>> | undefined,
): PromptPlan | null {
  const modeAnswer = answers?.mode
  let mode: PromptMode | null = null
  if (modeAnswer) {
    if (
      typeof modeAnswer.choice === 'string' &&
      (PROMPT_PLAN_MODES as readonly string[]).includes(modeAnswer.choice)
    ) {
      mode = modeAnswer.choice as PromptMode
    } else if (modeAnswer.probabilities) {
      const best = Object.entries(modeAnswer.probabilities)
        .filter(([id]) => (PROMPT_PLAN_MODES as readonly string[]).includes(id))
        .sort((a, b) => b[1] - a[1])[0]
      if (best) mode = best[0] as PromptMode
    }
  }
  if (!mode) return null
  const probability = modeAnswer?.probabilities?.[mode]
  const confidence =
    typeof modeAnswer?.confidence === 'number' && Number.isFinite(modeAnswer.confidence)
      ? modeAnswer.confidence
      : typeof probability === 'number'
        ? probability
        : 0
  const needAppPrompt =
    typeof answers?.needAppPrompt?.noul === 'number'
      ? answers.needAppPrompt.noul >= 0.5
      : mode !== 'chat'
  const needContext =
    typeof answers?.needContext?.noul === 'number'
      ? answers.needContext.noul >= 0.5
      : mode !== 'chat'
  if (mode === 'chat') {
    return { mode, includeAppPrompt: false, includeContext: false, confidence }
  }
  if (mode === 'ask') {
    // a general question carries no app rules; a question about the open
    // document needs both the rules and the context
    const aboutContent = needContext
    return {
      mode,
      includeAppPrompt: aboutContent || needAppPrompt,
      includeContext: aboutContent,
      confidence,
    }
  }
  if (mode === 'analyze' || mode === 'edit') {
    return { mode, includeAppPrompt: true, includeContext: true, confidence }
  }
  return { mode, includeAppPrompt: true, includeContext: needContext, confidence }
}
