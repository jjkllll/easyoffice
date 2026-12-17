import { describe, expect, it } from 'vitest'
import { SYSTEMONE_PROBE, buildSystemOneRequest, parseSystemOneResponse } from '../src'

describe('buildSystemOneRequest', () => {
  it('sends score levels as criteria', () => {
    const request = buildSystemOneRequest('state', {
      urgency: { type: 'score', instructions: 'How urgent?', levels: ['low', 'high'] },
    })
    expect(request.questions.urgency).toMatchObject({
      type: 'score',
      criteria: ['low', 'high'],
    })
  })

  it('keeps choice and noul questions as they are', () => {
    const request = buildSystemOneRequest('state', {
      route: { type: 'choice', instructions: 'Which team?', criteria: { billing: null } },
      angry: { type: 'noul', instructions: 'Angry?' },
    })
    expect(request.questions.route).toBeDefined()
    expect(request.questions.angry).toEqual({ type: 'noul', instructions: 'Angry?' })
  })
})

describe('parseSystemOneResponse', () => {
  it('reads a choice answer with probabilities and confidence', () => {
    const parsed = parseSystemOneResponse({
      answers: {
        route: {
          choice: 'billing',
          probabilities: { billing: 0.82, shipping: 0.18 },
          confidence: 0.64,
        },
      },
    })
    expect(parsed.answers.route?.choice).toBe('billing')
    expect(parsed.answers.route?.probabilities?.billing).toBeCloseTo(0.82)
    expect(parsed.answers.route?.confidence).toBeCloseTo(0.64)
  })

  it('refuses a response without answers', () => {
    expect(() => parseSystemOneResponse({})).toThrow()
  })

  it('ships a probe request that asks one yes/no question', () => {
    expect(Object.keys(SYSTEMONE_PROBE.questions)).toEqual(['ok'])
  })
})
