import { describe, expect, it } from 'vitest'
import {
  SYSTEMONE_PROBE,
  buildSystemOneRequest,
  parseSystemOneResponse,
  systemOneBytes,
} from '../src'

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

  it('never puts the local `levels` field on the wire', () => {
    // the decision router and the settings probe both send their questions
    // through this builder; a server rejects `levels`, so a mixed request
    // must serialize the score question as `criteria` only
    const request = buildSystemOneRequest('state', {
      relevance: { type: 'score', instructions: 'Relevant?', levels: ['no', 'yes'] },
      ok: { type: 'noul', instructions: 'Positive?' },
    })
    const wire = JSON.parse(JSON.stringify(request)) as {
      questions: Record<string, Record<string, unknown>>
    }
    for (const question of Object.values(wire.questions)) {
      expect(question).not.toHaveProperty('levels')
    }
    expect(wire.questions.relevance?.criteria).toEqual(['no', 'yes'])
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

  it('refuses an empty question set or a malformed question', () => {
    expect(() => buildSystemOneRequest('state', {})).toThrow('empty-request')
    // a score question without levels has nothing to score against
    expect(() =>
      buildSystemOneRequest('state', {
        bad: { type: 'score', instructions: 'x', levels: [] },
      }),
    ).toThrow('invalid-question')
    // a choice question with no options cannot be answered
    expect(() =>
      buildSystemOneRequest('state', {
        bad: { type: 'choice', instructions: 'x', criteria: {} },
      }),
    ).toThrow('invalid-question')
    expect(() =>
      buildSystemOneRequest('state', {
        bad: { type: 'noul', instructions: '   ' },
      }),
    ).toThrow('invalid-question')
  })

  it('measures a request in UTF-8 bytes, not characters', () => {
    const request = buildSystemOneRequest('把'.repeat(10), {
      ok: { type: 'noul', instructions: 'Positive?' },
    })
    expect(systemOneBytes(request)).toBeGreaterThan(10)
  })

  it('refuses a response without answers', () => {
    expect(() => parseSystemOneResponse({})).toThrow()
  })

  it('keeps a score legend that the server keys by level index', () => {
    // llama.cpp answers a score question with an object keyed 0..n; dropping
    // it as 'not an array' would lose the only human-readable level text
    const parsed = parseSystemOneResponse({
      answers: {
        urgency: {
          type: 'score',
          score: 1.25,
          probabilities: { '0': 0.25, '1': 0.5, '2': 0.25 },
          legend: { '0': 'can wait', '1': 'this week', '2': 'today' },
        },
      },
    })
    expect(parsed.answers.urgency?.legend).toEqual({
      '0': 'can wait',
      '1': 'this week',
      '2': 'today',
    })
  })

  it('ships a probe request that asks one yes/no question', () => {
    expect(Object.keys(SYSTEMONE_PROBE.questions)).toEqual(['ok'])
  })
})
