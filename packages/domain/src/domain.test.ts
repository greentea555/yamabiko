import { describe, expect, it } from 'vitest'
import {
  evaluateInboundAdmission,
  getJstDayKey,
  getPreviousMonthRange,
  initialAdmissionSnapshot,
  reviewClassification,
} from './index'

const classification = {
  category: 'JOIN',
  confidence: 0.98,
  summary: '入会についての問い合わせ',
  senderName: null,
  requiresHumanReview: false,
  reason: '入会の意向が明記されている',
}

describe('AI出力の確認判定（T-A02 / T-A03のスキーマ部分）', () => {
  it('JOINでも自信がなければ確認待ちにする', () => {
    expect(
      reviewClassification({ ...classification, confidence: 0.5 }),
    ).toMatchObject({ needsReview: true, reasons: ['LOW_CONFIDENCE'] })
  })
  it('高い確信度でも人への確認要求を維持する', () => {
    expect(
      reviewClassification({ ...classification, requiresHumanReview: true }),
    ).toMatchObject({ needsReview: true, reasons: ['HUMAN_REVIEW_REQUESTED'] })
  })
  it.each([
    { ...classification, confidence: 2 },
    { ...classification, confidence: Number.NaN },
    { ...classification, category: 'UNEXPECTED' },
    { ...classification, to: 'other@example.com' },
    { ...classification, senderName: '' },
    { ...classification, summary: '' },
    { ...classification, summary: 'あ'.repeat(101) },
  ])('不正な出力を拒否する', (input) => {
    expect(reviewClassification(input)).toMatchObject({
      needsReview: true,
      classification: null,
    })
  })
  it('氏名nullを許容し、Unicodeコードポイントで要約長を数える', () => {
    expect(
      reviewClassification({ ...classification, summary: '🌲'.repeat(100) })
        .needsReview,
    ).toBe(false)
  })
  it.each(['UNKNOWN', 'OTHER'])('%sは確認待ちにする', (category) => {
    expect(reviewClassification({ ...classification, category })).toMatchObject(
      { needsReview: true, reasons: ['AMBIGUOUS_CONTENT'] },
    )
  })
})

describe('受信予約ポリシー（永続化・同時実行は次段階）', () => {
  it('30通目は許可し、31通目は止める', () => {
    const snapshot = initialAdmissionSnapshot()
    expect(
      evaluateInboundAdmission({ ...snapshot, reservedCount: 29 }),
    ).toEqual({ action: 'RESERVE', nextCount: 30, nextState: 'LIMIT_REACHED' })
    expect(
      evaluateInboundAdmission({
        ...snapshot,
        reservedCount: 30,
        state: 'LIMIT_REACHED',
      }),
    ).toEqual({ action: 'BLOCK', reason: 'DAILY_LIMIT' })
  })
  it('同じ予約を二重加算しない', () => {
    expect(
      evaluateInboundAdmission({
        ...initialAdmissionSnapshot(),
        alreadyReserved: true,
      }),
    ).toEqual({ action: 'EXISTING' })
  })
  it('翌日でも停止状態を維持する', () => {
    expect(
      evaluateInboundAdmission({
        ...initialAdmissionSnapshot(),
        state: 'PAUSED',
        dayChanged: true,
      }),
    ).toEqual({ action: 'BLOCK', reason: 'PAUSED' })
  })
  it('30通到達後の日跨ぎは管理者確認へ回す', () => {
    expect(
      evaluateInboundAdmission({
        ...initialAdmissionSnapshot(),
        state: 'LIMIT_REACHED',
        reservedCount: 30,
        dayChanged: true,
      }),
    ).toEqual({ action: 'BLOCK', reason: 'PREVIOUS_DAY_LIMIT' })
  })
  it('上限未到達で日が変われば新しい日の枠を使う', () => {
    expect(
      evaluateInboundAdmission({
        ...initialAdmissionSnapshot(),
        reservedCount: 2,
        dayChanged: true,
      }),
    ).toEqual({ action: 'RESERVE', nextCount: 1, nextState: 'RUNNING' })
  })
  it.each([
    undefined,
    {},
    { ...initialAdmissionSnapshot(), reservedCount: -1 },
    { ...initialAdmissionSnapshot(), limit: 0 },
    { ...initialAdmissionSnapshot(), state: 'LIMIT_REACHED', reservedCount: 0 },
  ])('不正な制御状態では予約しない', (input) => {
    expect(evaluateInboundAdmission(input)).toEqual({
      action: 'BLOCK',
      reason: 'INVALID_STATE',
    })
  })
})

describe('JST境界（T-S09 / T-R02の日時部分）', () => {
  it('UTCの15時でJSTの日付が変わる', () => {
    expect(getJstDayKey(new Date('2026-12-31T14:59:59Z'))).toBe('2026-12-31')
    expect(getJstDayKey(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01')
  })
  it('年跨ぎの前月範囲を半開区間で返す', () => {
    const range = getPreviousMonthRange(new Date('2027-01-01T00:00:00+09:00'))
    expect(range.monthKey).toBe('2026-12')
    expect(range.start.toISOString()).toBe('2026-11-30T15:00:00.000Z')
    expect(range.end.toISOString()).toBe('2026-12-31T15:00:00.000Z')
  })
  it('うるう年の2月を29日として扱う', () => {
    const range = getPreviousMonthRange(new Date('2028-03-01T06:00:00+09:00'))
    expect((range.end.getTime() - range.start.getTime()) / 86400000).toBe(29)
  })
  it('不正な時刻は拒否する', () => {
    expect(() => getJstDayKey(new Date('invalid'))).toThrow('INVALID_TIMESTAMP')
  })
})
