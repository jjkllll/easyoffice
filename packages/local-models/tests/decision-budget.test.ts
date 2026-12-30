import { describe, expect, it } from 'vitest'
import {
  SYSTEMONE_LIMITS,
  buildPromptPlanQuestions,
  buildSkillQuestion,
  buildSystemOneRequest,
  candidateSkills,
  decisionState,
  systemOneBytes,
  type SkillApp,
} from '../src'

/**
 * The decision prompt is the first model call of a turn, so its size is a
 * contract, not a detail: these are the exact contexts each interface passes
 * (see each app's AiPanel). A new skill, a longer `when` line
 * or a heavier plan question has to fit the routing budget or fail here.
 */
const INTERFACES: Array<{ app: SkillApp; context: Record<string, boolean> }> = [
  { app: 'docs', context: { hasSelection: true, hasDocument: true } },
  { app: 'sheets', context: { hasWorkbook: true } },
  { app: 'slides', context: { hasDocument: true, hasSelection: true } },
  { app: 'pdf', context: { hasPdf: true } },
  { app: 'markdown', context: { hasSelection: true } },
  { app: 'html', context: {} },
  { app: 'image', context: { hasImage: true } },
  // the home assistant asks for the plan only; it offers no skill candidates
  { app: 'home', context: {} },
]

/** the shortest realistic command and the longest state the router accepts */
const INTENTS = ['把这段文字改成宋体', '把'.repeat(SYSTEMONE_LIMITS.stateChars)]

function requestFor(app: SkillApp, context: Record<string, boolean>, intent: string) {
  const state = decisionState(intent)
  expect(state, app).not.toBeNull()
  const skills = candidateSkills(app, context)
  const questions = buildPromptPlanQuestions()
  if (skills.length > 0) questions.skill = buildSkillQuestion(skills)
  return { request: buildSystemOneRequest(state, questions), skills }
}

describe('decision prompt budget', () => {
  it('keeps every interface inside the routing byte budget', () => {
    for (const { app, context } of INTERFACES) {
      for (const intent of INTENTS) {
        const { request } = requestFor(app, context, intent)
        const bytes = systemOneBytes(request)
        expect(bytes, `${app} @${intent.length} chars`).toBeLessThanOrEqual(
          SYSTEMONE_LIMITS.routingBytes,
        )
      }
    }
  })

  it('offers no more candidates than the protocol budget allows', () => {
    for (const { app, context } of INTERFACES) {
      const skills = candidateSkills(app, context)
      expect(skills.length, app).toBeLessThanOrEqual(SYSTEMONE_LIMITS.candidates)
    }
  })

  it('keeps every candidate line short enough to be read as one option', () => {
    for (const { app, context } of INTERFACES) {
      for (const skill of candidateSkills(app, context)) {
        expect([...skill.when].length, `${app}:${skill.id}`).toBeLessThanOrEqual(
          SYSTEMONE_LIMITS.whenChars,
        )
      }
    }
  })

  it('refuses a state longer than the router will send', () => {
    expect(decisionState('把'.repeat(SYSTEMONE_LIMITS.stateChars + 1))).toBeNull()
  })

  it('sends the plan questions alone when an interface has no candidates', () => {
    const { request } = requestFor('home', {}, INTENTS[0]!)
    expect(Object.keys(request.questions).sort()).toEqual(['mode', 'needAppPrompt', 'needContext'])
  })
})
