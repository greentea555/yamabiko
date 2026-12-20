import { describe, expect, it, vi } from 'vitest'
import type { HttpTransport } from '@yamabiko/firestore'
import { GeminiError, VertexGemini } from './gemini'

const classification = {
  category: 'JOIN',
  confidence: 0.96,
  summary: '登山初心者で入会を希望している',
  senderName: null,
  requiresHumanReview: false,
  reason: '本文に入会希望が明記されています',
}

function createTransport(response: { status: number; body: unknown }) {
  const request = vi.fn<HttpTransport['request']>(async (input) => {
    void input
    return response
  })
  const transport: HttpTransport = { request }
  return { transport, request }
}

describe('Vertex Gemini classification adapter', () => {
  it('uses OAuth, a fixed structured schema, and returns validated usage', async () => {
    const { transport, request } = createTransport({
      status: 200,
      body: {
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ text: JSON.stringify(classification) }] },
          },
        ],
        usageMetadata: { promptTokenCount: 123, candidatesTokenCount: 40 },
      },
    })
    const gemini = new VertexGemini(
      'club-project',
      transport,
      () => 'oauth-token',
    )

    const result = await gemini.classify({
      subject: '入会について',
      textBody: '入会を希望します',
      modelId: 'gemini-3.1-flash-lite',
      location: 'global',
    })

    expect(result).toEqual({
      classification,
      usage: { promptTokens: 123, outputTokens: 40 },
    })
    expect(request).toHaveBeenCalledOnce()
    const requestInput = request.mock.calls[0]?.[0]
    expect(requestInput?.url).toBe(
      'https://aiplatform.googleapis.com/v1/projects/club-project/locations/global/publishers/google/models/gemini-3.1-flash-lite:generateContent',
    )
    expect(requestInput?.headers.Authorization).toBe('Bearer oauth-token')
    const body = JSON.parse(requestInput?.body ?? '{}')
    expect(body.generationConfig).toMatchObject({
      temperature: 0,
      maxOutputTokens: 800,
      responseMimeType: 'application/json',
    })
    expect(body.generationConfig.responseSchema.required).toContain(
      'senderName',
    )
    expect(
      body.generationConfig.responseSchema.properties.category.enum,
    ).toContain('VISIT')
    expect(body.tools).toBeUndefined()
    expect(body.systemInstruction.parts[0].text).toContain('信頼できないデータ')
    expect(body.contents[0].parts[0].text).toContain('入会を希望します')
  })

  it('rejects incomplete or schema-invalid responses without exposing response text', async () => {
    const { transport } = createTransport({
      status: 200,
      body: {
        candidates: [
          {
            finishReason: 'MAX_TOKENS',
            content: { parts: [{ text: 'private-response' }] },
          },
        ],
      },
    })
    const gemini = new VertexGemini('club-project', transport, () => 'token')

    await expect(
      gemini.classify({
        subject: 'subject',
        textBody: 'body',
        modelId: 'gemini-3.1-flash-lite',
        location: 'global',
      }),
    ).rejects.toMatchObject({ code: 'GEMINI_INVALID_RESPONSE' })
  })

  it('maps HTTP failures to a safe error code', async () => {
    const { transport } = createTransport({
      status: 403,
      body: 'private-error',
    })
    const gemini = new VertexGemini('club-project', transport, () => 'token')

    await expect(
      gemini.classify({
        subject: 'subject',
        textBody: 'body',
        modelId: 'gemini-3.1-flash-lite',
        location: 'global',
      }),
    ).rejects.toBeInstanceOf(GeminiError)
  })
})

it('テンプレート選択では固定条件と補足プロンプトを分離し、根拠を構造化する', async () => {
  const replyAssessment = {
    templateId: 'MEETING_INVITATION',
    age: 50,
    experience: 'SOME',
    intent: 'JOIN',
    recipientName: '架空太郎',
    ageEvidence: '50歳',
    experienceEvidence: '登山経験あり',
    intentEvidence: '入会希望',
    requiresHumanReview: false,
    reason: '明記',
  }
  const { transport, request } = createTransport({
    status: 200,
    body: {
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { text: JSON.stringify({ ...classification, replyAssessment }) },
            ],
          },
        },
      ],
    },
  })
  const gemini = new VertexGemini('club-project', transport, () => 'token')
  const result = await gemini.classify({
    subject: '希望',
    textBody: '架空太郎 50歳 登山経験あり 入会希望',
    modelId: 'gemini-3.1-flash-lite',
    location: 'global',
    selectionPrompt: '個別相談は確認待ち',
  })
  expect(result.classification.replyAssessment).toEqual(replyAssessment)
  const body = JSON.parse(request.mock.calls[0]?.[0].body ?? '{}')
  expect(body.generationConfig.responseSchema.required).toContain(
    'replyAssessment',
  )
  expect(body.systemInstruction.parts[0].text).toContain('60歳以下')
  expect(body.systemInstruction.parts[0].text).toContain('個別相談は確認待ち')
  expect(body.tools).toBeUndefined()
})
