/// <reference types="node" />
import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import type { TransactionStore } from '@yamabiko/firestore'
import {
  renderAutoReply,
  MEETING_INVITATION_BODY,
  AUTO_REPLY_PROMPT,
} from '@yamabiko/domain'
import { AutoReplyStore } from './auto-reply-store'
import { executeAutoReply } from './auto-reply-worker'
import {
  ReplyGmail,
  buildReplyMime,
  singleMailbox,
  type PreparedReply,
} from './reply-gmail'
import { SyncStore } from './sync-store'
const nowValue = new Date('2026-12-17T03:00:00Z')
const template = {
  version: 1,
  enabled: true,
  approved: true,
  body: MEETING_INVITATION_BODY,
  selectionPrompt: AUTO_REPLY_PROMPT,
  validMonth: '2026-12',
  meetingAt: '2026-12-24T19:00:00+09:00',
}
const textBody = '架空太郎です。50歳です。高尾山を歩いています。体験希望です。'
const assessment = {
  templateId: 'MEETING_INVITATION' as const,
  age: 50,
  experience: 'SOME' as const,
  intent: 'TRIAL' as const,
  recipientName: '架空太郎',
  ageEvidence: '50歳です',
  experienceEvidence: '高尾山を歩いています',
  intentEvidence: '体験希望です',
  requiresHumanReview: false,
  reason: '明記された希望',
}
const classification = {
  category: 'VISIT' as const,
  confidence: 0.99,
  summary: '体験希望',
  senderName: '架空太郎',
  requiresHumanReview: false,
  reason: '明記',
  replyAssessment: assessment,
}
function setup() {
  let failSent = false
  let now = nowValue
  const data = new Map<string, Record<string, unknown>>(
    Object.entries({
      'outbox/auto-in1': {
        kind: 'AUTO',
        inquiryId: 'thread1',
        replyToMessageId: 'in1',
        baseVersion: 1,
        templateVersion: 1,
        body: renderAutoReply(template, '架空太郎', now),
        state: 'QUEUED',
      },
      'inquiries/thread1': {
        version: 1,
        needsReview: false,
        latestMessageId: 'in1',
        status: 'NEW',
        autoReplyState: 'QUEUED',
      },
      'messages/in1': {
        inquiryId: 'thread1',
        textBody,
        aiResult: classification,
        internalDate: new Date('2026-12-17T02:00:00Z'),
        suppressAutoReply: false,
      },
      'settings/autoReply': template,
      'settings/automation': { activationAt: new Date('2026-12-01T00:00:00Z') },
      'processingControl/inbound': { state: 'RUNNING', dayKey: '2026-12-17' },
      'workerState/outboundBudget': { dayKey: '2026-12-17' },
      'dailyOutboundUsage/2026-12-17': { recipients: 0 },
    }),
  )
  const db: TransactionStore = {
    run: async (operation) => {
      const writes = new Map<string, Record<string, unknown>>()
      const result = await operation({
        get: async (path) => data.get(path) ?? null,
        set: (path, value) => {
          if (
            failSent &&
            path === 'outbox/auto-in1' &&
            value.state === 'SENT'
          ) {
            failSent = false
            throw new Error('DB_UNAVAILABLE')
          }
          writes.set(path, value)
        },
      })
      for (const [path, value] of writes) data.set(path, value)
      return result
    },
  }
  const store = new AutoReplyStore(db, () => now)
  const gmail = {
    source: vi.fn(async () => ({
      to: 'sender@example.com',
      subject: '見学希望',
      inReplyTo: '<original@example.com>',
      references: '<original@example.com>',
    })),
    send: vi.fn(async () => 'sent1'),
    reconcile: vi.fn(async (): Promise<string | null> => 'sent1'),
  }
  const run = (dryRun = false) =>
    executeAutoReply({
      id: 'auto-in1',
      store,
      gmail,
      organization: 'club@example.com',
      dryRun,
      enabled: true,
    })
  return {
    db,
    store,
    gmail,
    data,
    run,
    failFinalization: () => {
      failSent = true
    },
    advance: () => {
      now = new Date(now.getTime() + 31 * 60000)
    },
  }
}
describe('自動返信・送信復旧', () => {
  it('1回だけ送り、送信履歴とversionを記録する', async () => {
    const s = setup()
    await s.run()
    await s.run()
    expect(s.gmail.send).toHaveBeenCalledOnce()
    expect(s.data.get('outbox/auto-in1')).toMatchObject({
      state: 'SENT',
      gmailMessageId: 'sent1',
    })
    expect(s.data.get('inquiries/thread1')).toMatchObject({
      pendingSendId: null,
      version: 2,
      status: 'AUTO_REPLIED',
    })
    expect(s.data.get('dailyOutboundUsage/2026-12-17')).toEqual({
      recipients: 1,
    })
  })
  it('Gmail成功後のDB失敗はSent照合で復旧し、再送しない', async () => {
    const s = setup()
    s.failFinalization()
    await s.run()
    expect(s.data.get('outbox/auto-in1')).toMatchObject({ state: 'UNKNOWN' })
    await s.run()
    expect(s.gmail.send).toHaveBeenCalledOnce()
    expect(s.gmail.reconcile).toHaveBeenCalledOnce()
    expect(s.data.get('outbox/auto-in1')).toMatchObject({ state: 'SENT' })
  })
  it('送信応答不明・Sent不在でも枠を戻さず最大3回まで照合する', async () => {
    const s = setup()
    s.gmail.send.mockRejectedValue(new Error('timeout'))
    s.gmail.reconcile.mockResolvedValue(null)
    await s.run()
    for (let i = 0; i < 5; i++) {
      await s.run()
      s.advance()
    }
    expect(s.gmail.send).toHaveBeenCalledOnce()
    expect(s.gmail.reconcile).toHaveBeenCalledTimes(3)
    expect(s.data.get('outbox/auto-in1')).toMatchObject({
      state: 'UNKNOWN',
      recoveryPending: false,
    })
    expect(s.data.get('dailyOutboundUsage/2026-12-17')).toEqual({
      recipients: 1,
    })
  })
  it('DRY_RUNを後から実送信に変更しても送らない', async () => {
    const s = setup()
    await s.run(true)
    await s.run(false)
    expect(s.gmail.send).not.toHaveBeenCalled()
    expect(s.data.get('outbox/auto-in1')).toMatchObject({ state: 'DRY_RUN' })
  })
  it('停止・日付境界・版変更・予算不足・曖昧さ・新着はHELD', async () => {
    for (const [path, patch] of [
      ['processingControl/inbound', { state: 'PAUSED' }],
      ['processingControl/inbound', { dayKey: '2026-12-16' }],
      ['settings/autoReply', { version: 2 }],
      ['settings/autoReply', { meetingAt: '2026-12-01T19:00:00+09:00' }],
      ['dailyOutboundUsage/2026-12-17', { recipients: 80 }],
      ['inquiries/thread1', { version: 2 }],
      ['messages/in1', { suppressAutoReply: true }],
      [
        'messages/in1',
        { aiResult: { ...classification, requiresHumanReview: true } },
      ],
    ] as const) {
      const s = setup()
      s.data.set(path, { ...s.data.get(path), ...patch })
      await s.run()
      expect(s.gmail.send).not.toHaveBeenCalled()
      expect(s.data.get('outbox/auto-in1')).toMatchObject({ state: 'HELD' })
    }
    const missing = setup()
    missing.data.delete('dailyOutboundUsage/2026-12-17')
    await missing.run()
    expect(missing.gmail.send).not.toHaveBeenCalled()
  })
  it('新規問い合わせの受信保存と同時に予約し、追加受信を自動返信しない', async () => {
    const s = setup()
    s.data.delete('inquiries/thread1')
    s.data.delete('messages/in1')
    s.data.delete('outbox/auto-in1')
    const sync = new SyncStore(s.db, () => nowValue)
    for (const id of ['in1', 'in2']) {
      s.data.set(`inboundReservations/${id}`, { threadId: 'thread1' })
      await sync.saveMessage(
        {
          id,
          threadId: 'thread1',
          internalDate: String(nowValue.getTime()),
          labelIds: ['INBOX'],
        },
        { subject: '体験希望', textBody, reviewReason: 'AI_NOT_CONNECTED' },
        false,
        false,
        classification,
        [],
        null,
        null,
        1,
      )
    }
    expect(s.data.get('outbox/auto-in1')).toMatchObject({ state: 'QUEUED' })
    expect(s.data.has('outbox/auto-in2')).toBe(false)
    await s.run()
    expect(s.gmail.send).not.toHaveBeenCalled()
  })
})
const prepared: PreparedReply = {
  to: 'sender@example.com',
  from: 'club@example.com',
  threadId: 'thread1',
  subject: '見学のご案内',
  inReplyTo: '<original@example.com>',
  references: '<original@example.com>',
  rfcMessageId: '<yamabiko.auto-in1@example.com>',
  body: '架空太郎様\nご案内です。',
}
const encode = (text: string) => Buffer.from(text).toString('base64')
it('MIMEは団体From/Reply-To・元スレッドヘッダー・UTF-8本文だけを構築', () => {
  const mime = buildReplyMime(prepared, encode)
  expect(mime).toContain('Reply-To: club@example.com')
  expect(mime).toContain('In-Reply-To: <original@example.com>')
  expect(mime).toContain(encode('架空太郎様\r\nご案内です。'))
  expect(() =>
    buildReplyMime(
      { ...prepared, subject: '件名\r\nBcc: attacker@example.com' },
      encode,
    ),
  ).toThrow()
  expect(
    buildReplyMime({ ...prepared, subject: '=?UTF-8?B?5L2T6aiT?=' }, encode),
  ).toContain('Subject: =?UTF-8?B?5L2T6aiT?=')
  expect(() =>
    singleMailbox('other@example.com, Name <sender@example.com>'),
  ).toThrow()
  expect(singleMailbox('架空の送信者 <sender@example.com>')).toBe(
    'sender@example.com',
  )
  expect(() => singleMailbox('one@example.com,two@example.com')).toThrow()
})
it('Gmailの追加受信・Reply-To不一致・認証不成立は送信対象にしない', async () => {
  const message = {
    id: 'in1',
    threadId: 'thread1',
    labelIds: ['INBOX'],
    payload: {
      headers: [
        { name: 'From', value: 'sender@example.com' },
        { name: 'Message-ID', value: '<original@example.com>' },
        { name: 'Subject', value: '見学希望' },
        {
          name: 'Authentication-Results',
          value: 'mx.google.com; dmarc=pass header.from=example.com',
        },
      ],
    },
  }
  const transport = {
    request: vi.fn(async () => ({
      status: 200,
      body: { id: 'thread1', messages: [message] },
    })),
  }
  const gmail = new ReplyGmail(transport, () => 'fake-token', encode)
  expect(
    await gmail.source('thread1', 'in1', 'club@example.com'),
  ).toMatchObject({ to: 'sender@example.com' })
  transport.request.mockResolvedValue({
    status: 200,
    body: { id: 'thread1', messages: [message, { ...message, id: 'in2' }] },
  })
  await expect(
    gmail.source('thread1', 'in1', 'club@example.com'),
  ).rejects.toThrow('THREAD_CHANGED')
  transport.request.mockResolvedValue({
    status: 200,
    body: {
      id: 'thread1',
      messages: [
        {
          ...message,
          payload: {
            headers: [
              ...message.payload.headers,
              { name: 'Reply-To', value: 'other@example.com' },
            ],
          },
        },
      ],
    },
  })
  await expect(
    gmail.source('thread1', 'in1', 'club@example.com'),
  ).rejects.toThrow('UNSAFE_RECIPIENT')
  transport.request.mockResolvedValue({
    status: 200,
    body: {
      id: 'thread1',
      messages: [
        {
          ...message,
          payload: {
            headers: message.payload.headers.filter(
              (h) => h.name !== 'Authentication-Results',
            ),
          },
        },
      ],
    },
  })
  await expect(
    gmail.source('thread1', 'in1', 'club@example.com'),
  ).rejects.toThrow('SENDER_AUTH_UNVERIFIED')
})

it('Gmail sendはthreadIdとMIMEを送り、Sent照合ではヘッダーと送信ラベルを一致確認する', async () => {
  const { request } = {
    request: vi.fn<import('@yamabiko/firestore').HttpTransport['request']>(),
  }
  const gmail = new ReplyGmail({ request }, () => 'test-token', encode)
  request.mockResolvedValueOnce({
    status: 200,
    body: { id: 'sent1', threadId: 'thread1' },
  })
  expect(await gmail.send(prepared)).toBe('sent1')
  const body = JSON.parse(request.mock.calls[0]?.[0].body ?? '{}')
  expect(body.threadId).toBe('thread1')
  expect(Buffer.from(body.raw, 'base64url').toString('utf8')).toContain(
    'Message-ID: <yamabiko.auto-in1@example.com>',
  )
  request.mockResolvedValueOnce({
    status: 200,
    body: { messages: [{ id: 'sent1' }] },
  })
  const sentMessage = {
    id: 'sent1',
    threadId: 'thread1',
    labelIds: ['SENT'],
    payload: {
      headers: [
        { name: 'Message-ID', value: prepared.rfcMessageId },
        { name: 'From', value: prepared.from },
        { name: 'To', value: prepared.to },
        { name: 'In-Reply-To', value: prepared.inReplyTo },
      ],
    },
  }
  request.mockResolvedValueOnce({ status: 200, body: sentMessage })
  expect(await gmail.reconcile(prepared)).toBe('sent1')
  request.mockResolvedValueOnce({
    status: 200,
    body: { messages: [{ id: 'sent1' }] },
  })
  request.mockResolvedValueOnce({
    status: 200,
    body: { ...sentMessage, labelIds: ['INBOX'] },
  })
  expect(await gmail.reconcile(prepared)).toBeNull()
  request.mockResolvedValueOnce({ status: 503, body: null })
  await expect(gmail.send(prepared)).rejects.toThrow('SEND_OUTCOME_UNKNOWN')
})
