import { beforeEach, describe, expect, it, vi } from 'vitest'
import { InboundService, type TransactionStore } from '@yamabiko/firestore'
import { SyncStore } from './sync-store'
import { executeWorker } from './worker'
import { GmailError, type GmailPort } from './gmail'

let data: Map<string, Record<string, unknown>>
const now = () => new Date('2026-12-13T03:00:00Z')
// 単一ワーカーの障害注入用。並行予約は別のEmulator試験で検証する。
const db: TransactionStore = {
  run: async (operation) => {
    const writes = new Map<string, Record<string, unknown>>()
    const result = await operation({
      get: async (path) => data.get(path) ?? null,
      set: (path, value, createOnly) => {
        if (createOnly && data.has(path)) throw new Error('ALREADY_EXISTS')
        writes.set(path, value)
      },
    })
    writes.forEach((value, path) => data.set(path, value))
    return result
  },
}
let gmail: GmailPort
const inbound = new InboundService(db, now)
const sync = new SyncStore(db, now)
const run = () =>
  executeWorker({
    gmail,
    inbound,
    sync,
    organizationEmail: 'club@example.com',
    now,
  })
beforeEach(() => {
  data = new Map(
    Object.entries({
      'settings/automation': {
        dailyInboundLimit: 30,
        activationAt: new Date('2026-12-01T00:00:00Z'),
      },
      'processingControl/inbound': {
        state: 'RUNNING',
        dayKey: '2026-12-13',
        version: 1,
        pauseEventId: null,
        reason: null,
        autoReplySuppressedUntil: null,
        skipBefore: null,
      },
      'dailyUsage/2026-12-13': { reservedCount: 0 },
      'discoveryUsage/2026-12-13': {
        pageAttempts: 0,
        candidateAttempts: 0,
        historyEvents: 0,
      },
      'workerState/sync': {
        historyId: '100',
        pageToken: null,
        pending: null,
        version: 1,
        budgetDay: '2026-12-13',
      },
    }),
  )
  gmail = {
    profile: vi.fn(async () => ({
      emailAddress: 'club@example.com',
      historyId: '200',
    })),
    history: vi.fn(async () => ({
      historyEvents: 2,
      ids: ['a', 'b'],
      historyId: '200',
      nextPageToken: null,
    })),
    metadata: vi.fn(async (id) => ({
      id,
      threadId: 'thread1',
      internalDate: String(new Date('2026-12-13T01:00:00Z').getTime()),
      labelIds: ['INBOX'],
    })),
    content: vi.fn(async () => ({
      subject: '架空の問い合わせ',
      textBody: '架空の本文',
      reviewReason: 'AI_NOT_CONNECTED',
    })),
  }
})
describe('受信ワーカーの障害境界', () => {
  it('停止中はprofileもGmail探索も呼ばない', async () => {
    data.set('processingControl/inbound', {
      ...data.get('processingControl/inbound'),
      state: 'PAUSED',
    })
    expect((await run()).state).toBe('PAUSED')
    expect(gmail.profile).not.toHaveBeenCalled()
  })
  it('30通目だけ本文を取得し31通目は現在位置を保存して停止', async () => {
    data.set('dailyUsage/2026-12-13', { reservedCount: 29 })
    expect((await run()).state).toBe('PAUSED')
    expect(gmail.content).toHaveBeenCalledTimes(1)
    expect(data.get('dailyUsage/2026-12-13')?.reservedCount).toBe(30)
    expect(data.get('workerState/sync')?.pending).toMatchObject({ index: 1 })
    expect(data.has('messages/b')).toBe(false)
  })
  it('本文取得に失敗しても予約とページを維持し、再実行で二重加算しない', async () => {
    vi.mocked(gmail.content).mockRejectedValueOnce(new Error('NETWORK_ERROR'))
    await expect(run()).rejects.toThrow('NETWORK_ERROR')
    expect(data.get('workerState/sync')?.historyId).toBe('100')
    expect(data.get('dailyUsage/2026-12-13')?.reservedCount).toBe(1)
    await run()
    expect(data.get('dailyUsage/2026-12-13')?.reservedCount).toBe(2)
    expect(data.get('messages/a')?.processingState).toBe('REVIEW_REQUIRED')
  })
  it('本文再試行は2回まで、その後は確認待ちで先に進む', async () => {
    vi.mocked(gmail.history).mockResolvedValue({
      historyEvents: 1,
      ids: ['a'],
      historyId: '200',
      nextPageToken: null,
    })
    vi.mocked(gmail.content).mockRejectedValue(new Error('NETWORK_ERROR'))
    await expect(run()).rejects.toThrow()
    await expect(run()).rejects.toThrow()
    await run()
    expect(gmail.content).toHaveBeenCalledTimes(2)
    expect(data.get('messages/a')?.reviewReason).toBe('BODY_ATTEMPTS_EXHAUSTED')
  })
  it('Spamも枠を使うが本文は取得しない', async () => {
    vi.mocked(gmail.metadata).mockResolvedValue({
      id: 'a',
      threadId: 'thread1',
      internalDate: String(now().getTime()),
      labelIds: ['SPAM'],
    })
    vi.mocked(gmail.history).mockResolvedValue({
      historyEvents: 1,
      ids: ['a'],
      historyId: '200',
      nextPageToken: null,
    })
    await run()
    expect(gmail.content).not.toHaveBeenCalled()
    expect(data.get('dailyUsage/2026-12-13')?.reservedCount).toBe(1)
    expect(data.get('messages/a')?.processingState).toBe('EXCLUDED')
  })
  it('history失効はチェックポイントを飛ばさず停止', async () => {
    vi.mocked(gmail.history).mockRejectedValue(
      new GmailError('GMAIL_NOT_FOUND'),
    )
    expect((await run()).state).toBe('PAUSED')
    expect(data.get('processingControl/inbound')?.reason).toBe(
      'HISTORY_EXPIRED',
    )
    expect(data.get('workerState/sync')?.historyId).toBe('100')
  })
  it('探索予算が尽きたらAPIを呼ばず停止', async () => {
    data.set('discoveryUsage/2026-12-13', {
      pageAttempts: 80,
      candidateAttempts: 0,
      historyEvents: 2000,
    })
    expect((await run()).state).toBe('PAUSED')
    expect(gmail.history).not.toHaveBeenCalled()
  })
  it('1日288回の空確認は履歴予算を消耗せず、API回数だけを数える', async () => {
    vi.mocked(gmail.history).mockResolvedValue({
      ids: [],
      historyId: '200',
      nextPageToken: null,
      historyEvents: 0,
    })
    for (let i = 0; i < 288; i++) await run()
    expect(data.get('processingControl/inbound')?.state).toBe('RUNNING')
    expect(data.get('discoveryUsage/2026-12-13')).toEqual({
      pageAttempts: 288,
      candidateAttempts: 0,
      historyEvents: 0,
    })
  })
  it('団体アカウント以外の実行を拒否', async () => {
    vi.mocked(gmail.profile).mockResolvedValue({
      emailAddress: 'wrong@example.com',
      historyId: '200',
    })
    await expect(run()).rejects.toThrow('MAILBOX_MISMATCH')
    expect(gmail.history).not.toHaveBeenCalled()
  })
  it('ページ処理後だけhistoryIdを確定し、既存担当者と返信状態を維持', async () => {
    data.set('inquiries/thread1', {
      subject: '元の件名',
      assigneeUid: 'operator1',
      autoReplyState: 'SENT',
      status: 'DONE',
      version: 1,
    })
    await run()
    expect(data.get('workerState/sync')?.historyId).toBe('200')
    expect(data.get('inquiries/thread1')).toMatchObject({
      status: 'NEW',
      needsReview: true,
      assigneeUid: 'operator1',
      autoReplyState: 'SENT',
    })
  })
})
