import { SyncStore } from '../../apps/gas/src/sync-store'
import { executeWorker } from '../../apps/gas/src/worker'
import { readFileSync } from 'node:fs'
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  FirestoreRestStore,
  InboundService,
} from '../../packages/firestore/src'

let env: RulesTestEnvironment
const clock = { value: new Date('2026-12-13T03:00:00Z') }
const store = new FirestoreRestStore({
  projectId: 'demo-yamabiko',
  emulatorOrigin: 'http://127.0.0.1:8080',
  accessToken: () => 'owner',
  waitBeforeRetry: async (attempt) => {
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.min(1600, 100 * 2 ** attempt) + Math.floor(Math.random() * 100),
      ),
    )
  },
  transport: {
    request: async (input) => {
      const response = await fetch(input.url, {
        method: input.method,
        headers: input.headers,
        ...(input.body ? { body: input.body } : {}),
        signal: AbortSignal.timeout(15000),
      })
      return { status: response.status, body: await response.json() }
    },
  },
})
const service = new InboundService(store, () => clock.value)
const initial = {
  state: 'RUNNING',
  dayKey: '2026-12-13',
  version: 1,
  pauseEventId: null,
  reason: null,
  autoReplySuppressedUntil: null,
  skipBefore: null,
}
const grant = {
  active: true,
  role: 'ADMIN',
  boundUid: 'admin',
  displayName: 'テスト管理者',
  version: 1,
}
async function seed(path: string, value: Record<string, unknown>) {
  await store.run(async (tx) => {
    tx.set(path, value)
  })
}
async function read(path: string) {
  return store.run(async (tx) => tx.get(path))
}
const candidate = (messageId: string) => ({
  messageId,
  threadId: 'thread1',
  receivedAt: new Date('2026-12-13T02:00:00Z'),
  kind: 'INBOUND' as const,
})
function client(
  uid = 'admin',
  email = 'admin@example.com',
  provider = 'google.com',
  verified = true,
) {
  return env
    .authenticatedContext(uid, {
      email,
      email_verified: verified,
      firebase: { sign_in_provider: provider },
    })
    .firestore()
}
async function pause() {
  await seed('dailyUsage/2026-12-13', { reservedCount: 30 })
  await service.reserveInboundSlot(candidate('overflow'))
}
async function request(id: string, extra = {}) {
  const control = (await read('processingControl/inbound')) as typeof initial
  await seed(`controlRequests/${id}`, {
    actorUid: 'admin',
    actorEmail: 'admin@example.com',
    action: 'RESUME',
    pauseEventId: control.pauseEventId,
    expectedVersion: control.version,
    resumeMode: 'BACKLOG',
    reason: '確認済み',
    state: 'REQUESTED',
    ...extra,
  })
}
beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080')
    throw new Error('LOCAL_EMULATOR_REQUIRED')
  env = await initializeTestEnvironment({
    projectId: 'demo-yamabiko',
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules: readFileSync('firebase/firestore.rules', 'utf8'),
    },
  })
})
afterAll(async () => {
  await env?.cleanup()
})
beforeEach(async () => {
  await env.clearFirestore()
  clock.value = new Date('2026-12-13T03:00:00Z')
  await seed('settings/automation', {
    dailyInboundLimit: 30,
    activationAt: new Date('2026-12-01T00:00:00Z'),
  })
  await seed('processingControl/inbound', initial)
  await seed('dailyUsage/2026-12-13', { reservedCount: 0 })
  await seed('access/admin@example.com', grant)
  await seed('inquiries/one', { subject: '架空の問い合わせ' })
})

describe('S-01〜05 原子的予約と再開', () => {
  it('30通目だけを予約し、並行する31通目は本文処理を許可しない', async () => {
    await seed('dailyUsage/2026-12-13', { reservedCount: 29 })
    const results = await Promise.all([
      service.reserveInboundSlot(candidate('a')),
      service.reserveInboundSlot(candidate('b')),
    ])
    expect(results.sort()).toEqual(['PAUSED', 'RESERVED'])
    expect(await read('dailyUsage/2026-12-13')).toEqual({ reservedCount: 30 })
    expect(await service.reserveInboundSlot(candidate('c'))).toBe('PAUSED')
    expect(await read('inboundReservations/c')).toBeNull()
  })
  it('同じmessageIdは同時実行でも1枠', async () => {
    const results = await Promise.all([
      service.reserveInboundSlot(candidate('same')),
      service.reserveInboundSlot(candidate('same')),
    ])
    expect(results.sort()).toEqual(['EXISTING', 'RESERVED'])
    expect(await read('dailyUsage/2026-12-13')).toEqual({ reservedCount: 1 })
  })
  it('30通到達の翌日は自動再開しない', async () => {
    await seed('processingControl/inbound', {
      ...initial,
      state: 'LIMIT_REACHED',
    })
    await seed('dailyUsage/2026-12-13', { reservedCount: 30 })
    clock.value = new Date('2026-12-13T15:00:00Z')
    expect(await service.reserveInboundSlot(candidate('next'))).toBe('PAUSED')
    expect(await read('processingControl/inbound')).toMatchObject({
      reason: 'PREVIOUS_DAY_LIMIT',
      dayKey: '2026-12-14',
    })
  })
  it('停止中の多数候補で行や監査を増やさない', async () => {
    await pause()
    const before = await read('processingControl/inbound')
    for (let i = 0; i < 5; i++)
      expect(await service.reserveInboundSlot(candidate(`blocked${i}`))).toBe(
        'PAUSED',
      )
    expect(await read('processingControl/inbound')).toEqual(before)
  })
  it('上限未満は日付境界で新しい枠を使う', async () => {
    await service.reserveInboundSlot(candidate('old'))
    clock.value = new Date('2026-12-13T15:00:00Z')
    expect(await service.reserveInboundSlot(candidate('new'))).toBe('RESERVED')
    expect(await read('dailyUsage/2026-12-14')).toEqual({ reservedCount: 1 })
  })
  it('カウンタ欠損・不正値では予約しない', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const { deleteDoc } = await import('firebase/firestore')
      await deleteDoc(doc(ctx.firestore(), 'dailyUsage/2026-12-13'))
    })
    await expect(service.reserveInboundSlot(candidate('x'))).rejects.toThrow()
    await seed('dailyUsage/2026-12-13', { reservedCount: -1 })
    await expect(service.reserveInboundSlot(candidate('x'))).rejects.toThrow()
    expect(await read('inboundReservations/x')).toBeNull()
  })
  it('送信・下書き・導入前は枠を使わない', async () => {
    expect(
      await service.reserveInboundSlot({ ...candidate('sent'), kind: 'SENT' }),
    ).toBe('IGNORED')
    expect(
      await service.reserveInboundSlot({
        ...candidate('draft'),
        kind: 'DRAFT',
      }),
    ).toBe('IGNORED')
    expect(
      await service.reserveInboundSlot({
        ...candidate('old'),
        receivedAt: new Date('2020-01-01'),
      }),
    ).toBe('IGNORED')
    expect(await read('dailyUsage/2026-12-13')).toEqual({ reservedCount: 0 })
  })
  it('停止と再開後は既存予約も外部処理直前に再確認', async () => {
    await service.reserveInboundSlot(candidate('beforePause'))
    expect(await service.getProcessingPermission('beforePause')).toEqual({
      allowed: true,
      suppressAutoReply: false,
    })
    await pause()
    expect(await service.getProcessingPermission('beforePause')).toEqual({
      allowed: false,
      suppressAutoReply: true,
    })
    clock.value = new Date('2026-12-14T03:00:00Z')
    expect(await service.reserveInboundSlot(candidate('blocked'))).toBe(
      'PAUSED',
    )
    expect(await read('dailyUsage/2026-12-14')).toEqual({ reservedCount: 0 })
    await request('resume1')
    await service.applyResumeRequest('resume1')
    expect(await service.getProcessingPermission('beforePause')).toEqual({
      allowed: true,
      suppressAutoReply: true,
    })
  })
  it('同日の再開で上限を戻さない', async () => {
    await pause()
    await request('resume1')
    expect(await service.applyResumeRequest('resume1')).toBe('REJECTED')
    expect(await read('controlRequests/resume1')).toMatchObject({
      result: 'NO_CAPACITY',
    })
    expect(await read('dailyUsage/2026-12-13')).toEqual({ reservedCount: 30 })
  })
  it('翌日の再開は冪等、保留分は自動返信抑止', async () => {
    await pause()
    await request('resume1')
    clock.value = new Date('2026-12-14T03:00:00Z')
    expect(await service.applyResumeRequest('resume1')).toBe('APPLIED')
    expect(await service.applyResumeRequest('resume1')).toBe('APPLIED')
    expect(await service.reserveInboundSlot(candidate('backlog'))).toBe(
      'RESERVED',
    )
    expect(await read('inboundReservations/backlog')).toMatchObject({
      suppressAutoReply: true,
    })
    expect(await read('coverageGaps/inbound-2')).toMatchObject({
      startedAt: new Date('2026-12-13T03:00:00Z'),
      mode: 'BACKLOG',
    })
  })
  it('依頼後の管理者失効を再確認', async () => {
    await pause()
    await request('resume1')
    await seed('access/admin@example.com', { ...grant, active: false })
    clock.value = new Date('2026-12-14T03:00:00Z')
    expect(await service.applyResumeRequest('resume1')).toBe('REJECTED')
    expect(await read('controlRequests/resume1')).toMatchObject({
      result: 'NOT_ADMIN',
    })
  })
  it('古い停止版の依頼は拒否', async () => {
    await pause()
    await request('resume1', { expectedVersion: 1 })
    clock.value = new Date('2026-12-14T03:00:00Z')
    expect(await service.applyResumeRequest('resume1')).toBe('REJECTED')
    expect(await read('controlRequests/resume1')).toMatchObject({
      result: 'STALE_REQUEST',
    })
  })
  it('SKIPでは保留分を予約せず原本や過去予約を消さない', async () => {
    await service.reserveInboundSlot(candidate('reserved'))
    await pause()
    await request('skip', { resumeMode: 'SKIP' })
    clock.value = new Date('2026-12-14T03:00:00Z')
    await service.applyResumeRequest('skip')
    expect(await service.reserveInboundSlot(candidate('backlog'))).toBe(
      'IGNORED',
    )
    expect(await read('inboundReservations/reserved')).not.toBeNull()
    await seed('dailyUsage/2026-12-14', { reservedCount: 30 })
    expect(await service.reserveInboundSlot(candidate('skippedAtLimit'))).toBe(
      'IGNORED',
    )
  })
})

describe('S-07 Gemini日次利用枠', () => {
  it('並行する分類予約でも日次100回を超えない', async () => {
    await seed('dailyAiUsage/2026-12-13', {
      attempts: 99,
      promptTokens: 0,
      outputTokens: 0,
    })
    await seed('inboundReservations/ai-a', { threadId: 'thread-a' })
    await seed('inboundReservations/ai-b', { threadId: 'thread-b' })
    const sync = new SyncStore(store, () => clock.value)

    const results = await Promise.all([
      sync.reserveClassificationAttempt('ai-a', 100),
      sync.reserveClassificationAttempt('ai-b', 100),
    ])

    expect(results.sort()).toEqual(['BUDGET_EXHAUSTED', 'RESERVED'])
    expect(await read('dailyAiUsage/2026-12-13')).toEqual({
      attempts: 100,
      promptTokens: 0,
      outputTokens: 0,
    })
  })
})

describe('認証とRules', () => {
  it('未ログイン・許可なし・未確認・別providerを拒否', async () => {
    for (const db of [
      env.unauthenticatedContext().firestore(),
      client('other', 'other@example.com'),
      client('admin', 'admin@example.com', 'password'),
      client('admin', 'admin@example.com', 'google.com', false),
    ]) {
      await assertFails(getDoc(doc(db, 'inquiries/one')))
    }
    await assertSucceeds(getDoc(doc(client(), 'inquiries/one')))
  })
  it('UID変更・失効を拒否', async () => {
    await assertFails(getDoc(doc(client('different'), 'inquiries/one')))
    await seed('access/admin@example.com', { ...grant, active: false })
    await assertFails(getDoc(doc(client(), 'inquiries/one')))
  })
  it('ブラウザからカウンタ・送信・役割・偽監査の変更を拒否', async () => {
    const db = client()
    for (const path of [
      'dailyUsage/2026-12-13',
      'processingControl/inbound',
      'inboundReservations/a',
      'sendJobs/a',
      'auditEvents/forged',
    ])
      await assertFails(setDoc(doc(db, path), { value: 1 }))
    await assertFails(
      updateDoc(doc(db, 'access/admin@example.com'), { role: 'VIEWER' }),
    )
  })
  it('初回UID紐付けは対応する監査と一括でのみ許可', async () => {
    await seed('access/admin@example.com', { ...grant, boundUid: null })
    const db = client()
    const updates = {
      boundUid: 'admin',
      version: 2,
      updatedAt: serverTimestamp(),
      lastAuditId: 'bind1',
    }
    await assertFails(updateDoc(doc(db, 'access/admin@example.com'), updates))
    const batch = writeBatch(db)
    batch.update(doc(db, 'access/admin@example.com'), updates)
    batch.set(doc(db, 'auditEvents/bind1'), {
      action: 'BIND_ACCESS',
      actorUid: 'admin',
      target: 'access/admin@example.com',
      beforeVersion: 1,
      afterVersion: 2,
      at: serverTimestamp(),
    })
    await assertSucceeds(batch.commit())
    await assertFails(
      updateDoc(doc(db, 'access/admin@example.com'), {
        boundUid: 'attacker',
        version: 3,
      }),
    )
    await assertSucceeds(getDoc(doc(db, 'inquiries/one')))
  })
  it('管理者のみ現在の停止版へ再開依頼可能', async () => {
    await pause()
    const payload = {
      actorUid: 'admin',
      actorEmail: 'admin@example.com',
      action: 'RESUME',
      pauseEventId: 'inbound-2',
      expectedVersion: 2,
      resumeMode: 'BACKLOG',
      reason: '確認済み',
      state: 'REQUESTED',
      createdAt: serverTimestamp(),
    }
    await assertSucceeds(
      setDoc(doc(client(), 'controlRequests/valid'), payload),
    )
    await assertFails(
      setDoc(doc(client(), 'controlRequests/stale'), {
        ...payload,
        expectedVersion: 1,
      }),
    )
    await seed('access/admin@example.com', { ...grant, role: 'VIEWER' })
    await assertSucceeds(getDoc(doc(client(), 'inquiries/one')))
    await assertFails(setDoc(doc(client(), 'controlRequests/viewer'), payload))
  })
})

describe('GmailワーカーとFirestoreの接続（Gmailは架空）', () => {
  it('受信保存と同期進捗を永続化し、再実行でも件数を増やさない', async () => {
    await seed('workerState/sync', {
      historyId: '100',
      pageToken: null,
      pending: null,
      version: 1,
      budgetDay: '2026-12-13',
    })
    await seed('discoveryUsage/2026-12-13', {
      pageAttempts: 0,
      candidateAttempts: 0,
      historyEvents: 0,
    })
    const sync = new SyncStore(store, () => clock.value)
    const gmail = {
      profile: async () => ({
        emailAddress: 'club@example.com',
        historyId: '200',
      }),
      history: async () => ({
        historyEvents: 1,
        ids: ['first'],
        historyId: '200',
        nextPageToken: null,
      }),
      metadata: async () => ({
        id: 'first',
        threadId: 'thread1',
        internalDate: String(clock.value.getTime()),
        labelIds: ['INBOX'],
      }),
      content: async () => ({
        subject: '架空の受信',
        textBody: '架空の本文',
        reviewReason: 'AI_NOT_CONNECTED',
      }),
    }
    const run = () =>
      executeWorker({
        gmail,
        sync,
        inbound: service,
        organizationEmail: 'club@example.com',
        now: () => clock.value,
        geminiEnabled: true,
        modelId: 'gemini-3.1-flash-lite',
        location: 'global',
        gemini: {
          classify: async () => ({
            classification: {
              category: 'JOIN',
              confidence: 0.96,
              summary: '入会を希望している',
              senderName: null,
              requiresHumanReview: false,
              reason: '本文に入会希望が明記されています',
            },
            usage: { promptTokens: 110, outputTokens: 35 },
          }),
        },
      })
    await run()
    await run()
    expect(await read('dailyUsage/2026-12-13')).toEqual({ reservedCount: 1 })
    expect(await read('messages/first')).toMatchObject({
      processingState: 'CLASSIFIED',
      textBody: '架空の本文',
      aiResult: { category: 'JOIN', confidence: 0.96 },
      aiUsage: { promptTokens: 110, outputTokens: 35 },
    })
    expect(await read('dailyAiUsage/2026-12-13')).toEqual({
      attempts: 1,
      promptTokens: 110,
      outputTokens: 35,
    })
    expect(await read('inquiries/thread1')).toMatchObject({
      category: 'JOIN',
      aiCategory: 'JOIN',
      summary: '入会を希望している',
      needsReview: false,
    })
    expect(await read('workerState/sync')).toMatchObject({
      historyId: '200',
      pending: null,
    })
    expect(await read('inquiries/thread1')).toMatchObject({ status: 'NEW' })
  })
  it('探索前の日跨ぎ判定で停止を確定する', async () => {
    await seed('processingControl/inbound', {
      ...initial,
      state: 'LIMIT_REACHED',
    })
    await seed('dailyUsage/2026-12-13', { reservedCount: 30 })
    clock.value = new Date('2026-12-13T15:00:00Z')
    expect(await service.checkDiscoveryAllowed()).toBe(false)
    expect(await read('processingControl/inbound')).toMatchObject({
      state: 'PAUSED',
      reason: 'PREVIOUS_DAY_LIMIT',
    })
  })
})

describe('AI予約の停止・欠損境界', () => {
  it('使用中の日次カウンタが消えた場合は0扱いで再開しない', async () => {
    await service.reserveInboundSlot(candidate('aiFirst'))
    await service.reserveInboundSlot(candidate('aiSecond'))
    const sync = new SyncStore(store, () => clock.value)
    expect(await sync.reserveClassificationAttempt('aiFirst', 100)).toBe(
      'RESERVED',
    )
    await env.withSecurityRulesDisabled(async (ctx) => {
      const { deleteDoc } = await import('firebase/firestore')
      await deleteDoc(doc(ctx.firestore(), 'dailyAiUsage/2026-12-13'))
    })
    await expect(
      sync.reserveClassificationAttempt('aiSecond', 100),
    ).rejects.toThrow('AI_USAGE_MISSING')
    expect(await read('inboundReservations/aiSecond')).not.toHaveProperty(
      'aiState',
    )
  })
  it('停止確定後はAI予約も拒否する', async () => {
    await service.reserveInboundSlot(candidate('aiPaused'))
    await service.checkDiscoveryAllowed('MANUAL_PAUSE')
    const sync = new SyncStore(store, () => clock.value)
    expect(await sync.reserveClassificationAttempt('aiPaused', 100)).toBe(
      'PAUSED',
    )
    expect(await read('dailyAiUsage/2026-12-13')).toBeNull()
  })
})

describe('F-06 本人専用の返信下書き', () => {
  async function saveDraft(
    body = '架空の返信',
    revision = 1,
    extra = {},
    auditOnly = false,
  ) {
    const db = client()
    const auditId = `draft-${revision}`
    const batch = writeBatch(db)
    if (!auditOnly)
      batch.set(doc(db, 'drafts/admin_one'), {
        ownerUid: 'admin',
        inquiryId: 'one',
        body,
        baseVersion: 1,
        revision,
        updatedAt: serverTimestamp(),
        lastAuditId: auditId,
        ...extra,
      })
    batch.set(doc(db, `auditEvents/${auditId}`), {
      action: 'SAVE_DRAFT',
      actorUid: 'admin',
      target: 'drafts/admin_one',
      beforeVersion: revision - 1,
      afterVersion: revision,
      at: serverTimestamp(),
    })
    return batch.commit()
  }
  beforeEach(async () => {
    await seed('inquiries/one', { subject: '架空の問い合わせ', version: 1 })
  })
  it('本人が監査付きで保存でき、他の管理者には読ませない', async () => {
    await assertSucceeds(getDoc(doc(client(), 'drafts/admin_one')))
    await assertSucceeds(saveDraft())
    await assertSucceeds(saveDraft('編集済み', 2))
    await assertSucceeds(getDoc(doc(client(), 'drafts/admin_one')))
    await seed('access/other@example.com', { ...grant, boundUid: 'other' })
    await assertFails(
      getDoc(doc(client('other', 'other@example.com'), 'drafts/admin_one')),
    )
    await assertFails(
      getDoc(doc(env.unauthenticatedContext().firestore(), 'drafts/admin_one')),
    )
    await seed('access/admin@example.com', { ...grant, role: 'VIEWER' })
    await assertFails(getDoc(doc(client(), 'drafts/admin_one')))
    await assertFails(saveDraft('閲覧者', 3))
  })
  it('並行更新は同じrevisionを上書きできない', async () => {
    await saveDraft()
    const results = await Promise.allSettled([
      saveDraft('A', 2),
      saveDraft('B', 2),
    ])
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1)
    expect(await read('drafts/admin_one')).toMatchObject({ revision: 2 })
  })
  it('新着・任意宛先・所有者変更・過大本文・監査だけの捏造を拒否', async () => {
    await assertFails(saveDraft('本文', 1, { to: 'other@example.com' }))
    await assertFails(saveDraft('本文', 1, { ownerUid: 'other' }))
    await assertFails(saveDraft('x'.repeat(10001)))
    await assertFails(saveDraft('本文', 1, {}, true))
    await saveDraft()
    await assertFails(
      updateDoc(doc(client(), 'drafts/admin_one'), {
        body: '監査なし',
        revision: 2,
        updatedAt: serverTimestamp(),
      }),
    )
    await seed('inquiries/one', { subject: '新着', version: 2 })
    await assertFails(saveDraft('古い履歴', 2))
    await assertSucceeds(saveDraft('確認済み', 2, { baseVersion: 2 }))
    await seed('access/admin@example.com', { ...grant, active: false })
    await assertFails(saveDraft('権限失効', 3, { baseVersion: 2 }))
  })
})

describe('自動返信テンプレートの管理権限と送信枠', () => {
  const template = {
    version: 1,
    enabled: true,
    approved: true,
    body: '{{recipientName}}様\n例会は{{meetingDate}} {{meetingTime}}です。',
    selectionPrompt: '条件を確認する',
    meetingAt: '2026-12-24T19:00:00+09:00',
    validMonth: '2026-12',
  }
  async function saveTemplate(extra = {}, withAudit = true) {
    const db = client()
    const batch = writeBatch(db)
    batch.set(doc(db, 'settings/autoReply'), {
      ...template,
      updatedBy: 'admin',
      updatedAt: serverTimestamp(),
      lastAuditId: 'template-audit',
      ...extra,
    })
    if (withAudit)
      batch.set(doc(db, 'auditEvents/template-audit'), {
        action: 'UPDATE_AUTO_REPLY_TEMPLATE',
        actorUid: 'admin',
        target: 'settings/autoReply',
        beforeVersion: 0,
        afterVersion: 1,
        at: serverTimestamp(),
      })
    return batch.commit()
  }
  it('管理者は監査と同時に更新でき、担当者・偽監査・余計な宛先を拒否する', async () => {
    await assertFails(saveTemplate({}, false))
    await assertFails(saveTemplate({ to: 'attacker@example.com' }))
    await assertFails(saveTemplate({ approved: false }))
    await seed('access/admin@example.com', { ...grant, role: 'OPERATOR' })
    await assertFails(saveTemplate())
    await seed('access/admin@example.com', grant)
    await assertSucceeds(saveTemplate())
    await assertFails(saveTemplate())
    await assertFails(
      setDoc(doc(client(), 'outbox/forged'), { state: 'QUEUED' }),
    )
    await assertFails(
      setDoc(doc(client(), 'dailyOutboundUsage/2026-12-13'), { recipients: 0 }),
    )
  })
  async function prepareJobs() {
    const { renderAutoReply } = await import('../../packages/domain/src')
    await seed('settings/autoReply', template)
    await seed('workerState/outboundBudget', { dayKey: '2026-12-13' })
    await seed('dailyOutboundUsage/2026-12-13', { recipients: 79 })
    for (const id of ['a', 'b']) {
      await seed(`inquiries/thread-${id}`, {
        version: 1,
        needsReview: false,
        latestMessageId: id,
        status: 'NEW',
      })
      await seed(`messages/${id}`, {
        inquiryId: `thread-${id}`,
        textBody: '架空太郎 50歳 登山経験あり 入会希望',
        internalDate: clock.value,
        suppressAutoReply: false,
        aiResult: {
          category: 'JOIN',
          confidence: 0.99,
          requiresHumanReview: false,
          replyAssessment: {
            templateId: 'MEETING_INVITATION',
            age: 50,
            experience: 'SOME',
            intent: 'JOIN',
            recipientName: '架空太郎',
            ageEvidence: '50歳',
            experienceEvidence: '登山経験あり',
            intentEvidence: '入会希望',
            requiresHumanReview: false,
            reason: '条件が明記',
          },
        },
      })
      await seed(`outbox/auto-${id}`, {
        kind: 'AUTO',
        inquiryId: `thread-${id}`,
        replyToMessageId: id,
        baseVersion: 1,
        templateVersion: 1,
        body: renderAutoReply(template, '架空太郎', clock.value),
        state: 'QUEUED',
      })
    }
  }
  it('79宛先からの同時送信予約でも80を超えない', async () => {
    const { AutoReplyStore } =
      await import('../../apps/gas/src/auto-reply-store')
    await prepareJobs()
    const replies = new AutoReplyStore(store, () => clock.value)
    const results = await Promise.allSettled(
      ['a', 'b'].map((id) =>
        replies.reserve(
          `auto-${id}`,
          {
            to: `${id}@example.com`,
            subject: '件名',
            inReplyTo: `<${id}@example.com>`,
            references: `<${id}@example.com>`,
          },
          'club@example.com',
          false,
        ),
      ),
    )
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1)
    expect(await read('dailyOutboundUsage/2026-12-13')).toEqual({
      recipients: 80,
    })
  })
  it('同じ宛先の別問い合わせにも24時間の間隔を原子的に適用する', async () => {
    const { AutoReplyStore } =
      await import('../../apps/gas/src/auto-reply-store')
    await prepareJobs()
    await seed('dailyOutboundUsage/2026-12-13', { recipients: 0 })
    const replies = new AutoReplyStore(store, () => clock.value)
    const source = {
      to: 'sender@example.com',
      subject: '件名',
      inReplyTo: '<original@example.com>',
      references: '<original@example.com>',
    }
    const results = await Promise.allSettled(
      ['a', 'b'].map((id) =>
        replies.reserve(`auto-${id}`, source, 'club@example.com', false),
      ),
    )
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1)
    expect(await read('dailyOutboundUsage/2026-12-13')).toEqual({
      recipients: 1,
    })
  })
})
