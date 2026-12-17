import { describe, expect, it } from 'vitest'
import {
  eligibleReply,
  renderAutoReply,
  MEETING_INVITATION_BODY,
  AUTO_REPLY_PROMPT,
  type AutoReplyTemplate,
} from './auto-reply'
const now = new Date('2026-12-17T03:00:00Z')
const body = '架空太郎です。60歳です。高尾山を歩いています。入会希望です。'
const assessment = {
  templateId: 'MEETING_INVITATION',
  age: 60,
  experience: 'SOME',
  intent: 'JOIN',
  recipientName: '架空太郎',
  ageEvidence: '60歳です',
  experienceEvidence: '高尾山を歩いています',
  intentEvidence: '入会希望です',
  requiresHumanReview: false,
  reason: '本人の明記あり',
}
const template: AutoReplyTemplate = {
  version: 1,
  enabled: true,
  approved: true,
  body: MEETING_INVITATION_BODY,
  selectionPrompt: AUTO_REPLY_PROMPT,
  validMonth: '2026-12',
  meetingAt: '2026-12-24T19:00:00+09:00',
}
describe('例会案内テンプレート', () => {
  it('60歳を含め、根拠が揃う場合だけ案内を選ぶ', () => {
    expect(eligibleReply(assessment, body)).not.toBeNull()
    for (const change of [
      { age: 61 },
      { age: null },
      { experience: 'NONE' },
      { experience: 'UNKNOWN' },
      { intent: 'OTHER' },
      { requiresHumanReview: true },
      { recipientName: null },
      { ageEvidence: '50歳です' },
      { recipientName: '別人' },
      { templateId: 'REVIEW' },
    ])
      expect(eligibleReply({ ...assessment, ...change }, body)).toBeNull()
    expect(eligibleReply({ ...assessment, age: 6 }, body)).toBeNull()
  })
  it('本文の固定変数だけを置換し、過去の日程を残さない', () => {
    const result = renderAutoReply(template, '架空太郎', now)
    expect(result).toContain('架空太郎様')
    expect(result).toContain('2026年12月24日（木）の19:00')
    expect(result).not.toContain('{{')
    expect(result).not.toContain('11/26')
  })
  it('未承認・日付不正・期限切れ・月替わり・未知変数を拒否', () => {
    for (const change of [
      { approved: false },
      { enabled: false },
      { validMonth: '2026-11' },
      { meetingAt: '' },
      { meetingAt: '2026-12-01T19:00:00+09:00' },
      { meetingAt: '2027-02-30T19:00:00+09:00' },
      { body: template.body + '{{internalNote}}' },
      { body: '名前だけ{{recipientName}}' },
    ])
      expect(() =>
        renderAutoReply({ ...template, ...change }, '架空太郎', now),
      ).toThrow()
    expect(() =>
      renderAutoReply(
        { ...template, meetingAt: '2027-01-20T19:00:00+09:00' },
        '架空太郎',
        new Date('2026-12-31T15:00:00Z'),
      ),
    ).toThrow()
    expect(() => renderAutoReply(template, '架空\n名前', now)).toThrow()
  })
})
