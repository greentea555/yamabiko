import type { Category } from '@yamabiko/domain'

export interface DemoInquiry {
  id: string
  senderName: string
  email: string
  category: Category
  subject: string
  summary: string
  body: string
  needsReview: boolean
  reviewReason: string | null
  receivedAt: string
}

// 実在の人物・団体・メールから作成しない。
export const demoInquiries: readonly DemoInquiry[] = [
  {
    id: 'demo-join',
    senderName: 'サンプル利用者A',
    email: 'visitor-a@example.com',
    category: 'JOIN',
    subject: '入会について教えてください',
    summary: '入会の流れと、初心者が参加できる活動を知りたい。',
    body: 'はじめまして。登山を始めたばかりです。入会までの流れを教えていただけますか。',
    needsReview: false,
    reviewReason: null,
    receivedAt: '2026-12-13T09:10:00+09:00',
  },
  {
    id: 'demo-visit',
    senderName: 'サンプル利用者B',
    email: 'visitor-b@example.com',
    category: 'VISIT',
    subject: '体験参加の相談',
    summary: '体験に参加したいが、活動内容が自分に合うか相談したい。',
    body: '体験参加に興味があります。体力に少し不安があるので、参加できる活動について相談したいです。',
    needsReview: true,
    reviewReason: '個別の参加判断が必要です。担当者が内容を確認してください。',
    receivedAt: '2026-12-13T10:20:00+09:00',
  },
  {
    id: 'demo-question',
    senderName: 'サンプル利用者C',
    email: 'visitor-c@example.com',
    category: 'QUESTION',
    subject: '活動の見学について',
    summary: '見学の申込方法についての問い合わせ。',
    body: '活動を見学する場合、どのように申し込めばよいでしょうか。',
    needsReview: true,
    reviewReason: '自動返信の対象外です。案内内容を確認してください。',
    receivedAt: '2026-12-12T16:40:00+09:00',
  },
]
