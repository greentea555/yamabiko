import { z } from 'zod'
import { getJstDayKey } from '@yamabiko/domain'
import type { TransactionStore } from '@yamabiko/firestore'
import type { HistoryPage, MailContent, MailMetadata } from './gmail'

const syncSchema = z.object({
  historyId: z.string().regex(/^\d+$/),
  pageToken: z.string().nullable(),
  pending: z
    .object({
      ids: z.array(z.string()).max(25),
      index: z.number().int().min(0).max(25),
      historyId: z.string(),
      nextPageToken: z.string().nullable(),
    })
    .nullable(),
  version: z.number().int().positive(),
  budgetDay: z.string(),
})
export type SyncState = z.infer<typeof syncSchema>
const budgetSchema = z.object({
  pageAttempts: z.number().int().min(0).max(576),
  historyEvents: z.number().int().min(0).max(2000),
  candidateAttempts: z.number().int().min(0).max(1000),
})
export class SyncStore {
  constructor(
    private readonly db: TransactionStore,
    private readonly now: () => Date,
  ) {}
  async sync() {
    return this.db.run(async (tx) =>
      syncSchema.parse(await tx.get('workerState/sync')),
    )
  }
  async reserveDiscovery(kind: 'page' | 'candidate') {
    return this.db.run(async (tx) => {
      const sync = syncSchema.parse(await tx.get('workerState/sync'))
      const today = getJstDayKey(this.now())
      if (sync.budgetDay > today) throw new Error('CLOCK_MOVED_BACKWARDS')
      const budget = budgetSchema.parse(
        (await tx.get(`discoveryUsage/${today}`)) ??
          (sync.budgetDay < today
            ? { pageAttempts: 0, candidateAttempts: 0, historyEvents: 0 }
            : null),
      )
      const key = kind === 'page' ? 'pageAttempts' : 'candidateAttempts'
      if (
        budget[key] >= (kind === 'page' ? 576 : 1000) ||
        (kind === 'page' && budget.historyEvents + 25 > 2000)
      )
        return false
      tx.set(`discoveryUsage/${today}`, {
        ...budget,
        [key]: budget[key] + 1,
        historyEvents: budget.historyEvents + (kind === 'page' ? 25 : 0),
      })
      if (sync.budgetDay !== today)
        tx.set('workerState/sync', { ...sync, budgetDay: today })
      return { dayKey: today }
    })
  }
  async savePage(version: number, page: HistoryPage, chargedDay: string) {
    return this.db.run(async (tx) => {
      const sync = syncSchema.parse(await tx.get('workerState/sync'))
      if (sync.version !== version || sync.pending)
        throw new Error('STALE_SYNC')
      const budget = budgetSchema.parse(
        await tx.get(`discoveryUsage/${chargedDay}`),
      )
      const events = z.number().int().min(0).max(25).parse(page.historyEvents)
      if (budget.historyEvents < 25)
        throw new Error('MISSING_HISTORY_RESERVATION')
      tx.set(`discoveryUsage/${chargedDay}`, {
        ...budget,
        historyEvents: budget.historyEvents - 25 + events,
      })
      tx.set('workerState/sync', {
        ...sync,
        pending: { ...page, index: 0 },
        version: version + 1,
      })
    })
  }
  async advance(version: number) {
    return this.db.run(async (tx) => {
      const sync = syncSchema.parse(await tx.get('workerState/sync'))
      if (sync.version !== version || !sync.pending)
        throw new Error('STALE_SYNC')
      const pending = { ...sync.pending, index: sync.pending.index + 1 }
      const finished = pending.index >= pending.ids.length
      tx.set('workerState/sync', {
        ...sync,
        version: version + 1,
        pending: finished ? null : pending,
        historyId:
          finished && !pending.nextPageToken
            ? pending.historyId
            : sync.historyId,
        pageToken: finished ? pending.nextPageToken : sync.pageToken,
      })
    })
  }
  async hasMessage(messageId: string) {
    return this.db.run(
      async (tx) => (await tx.get(`messages/${messageId}`)) !== null,
    )
  }
  async reserveBodyAttempt(messageId: string) {
    return this.db.run(async (tx) => {
      const raw = z
        .record(z.string(), z.unknown())
        .parse(await tx.get(`inboundReservations/${messageId}`))
      const attempts = z
        .number()
        .int()
        .min(0)
        .max(2)
        .parse(raw.bodyAttempts ?? 0)
      if (attempts >= 2) return false
      tx.set(`inboundReservations/${messageId}`, {
        ...raw,
        bodyAttempts: attempts + 1,
      })
      return true
    })
  }
  async saveMessage(
    meta: MailMetadata,
    content: MailContent,
    excluded: boolean,
    suppressAutoReply: boolean,
  ) {
    return this.db.run(async (tx) => {
      const existing = await tx.get(`messages/${meta.id}`)
      const reservation = z
        .record(z.string(), z.unknown())
        .parse(await tx.get(`inboundReservations/${meta.id}`))
      const inquiryRaw = await tx.get(`inquiries/${meta.threadId}`)
      const inquiry =
        inquiryRaw === null
          ? null
          : z.record(z.string(), z.unknown()).parse(inquiryRaw)
      if (existing) return
      const receivedAt = z.coerce.date().parse(Number(meta.internalDate))
      const now = this.now()
      tx.set(
        `messages/${meta.id}`,
        {
          inquiryId: meta.threadId,
          direction: 'INBOUND',
          internalDate: receivedAt,
          textBody: content.textBody,
          subject: content.subject,
          processingState: excluded ? 'EXCLUDED' : 'REVIEW_REQUIRED',
          reviewReason: content.reviewReason,
          suppressAutoReply,
          schemaVersion: 1,
        },
        true,
      )
      tx.set(`inboundReservations/${meta.id}`, {
        ...reservation,
        state: excluded ? 'EXCLUDED' : 'REVIEW_REQUIRED',
        completedAt: now,
      })
      if (excluded) return
      const lastInboundAt =
        inquiry?.lastInboundAt instanceof Date &&
        inquiry.lastInboundAt > receivedAt
          ? inquiry.lastInboundAt
          : receivedAt
      tx.set(`inquiries/${meta.threadId}`, {
        ...inquiry,
        subject: inquiry?.subject ?? content.subject,
        firstReceivedAt: inquiry?.firstReceivedAt ?? receivedAt,
        lastInboundAt,
        status: 'NEW',
        category: inquiry?.category ?? 'UNKNOWN',
        needsReview: true,
        needsReviewSince: now,
        reviewReasons: [
          content.reviewReason,
          ...(suppressAutoReply ? ['BACKLOG_IMPORT'] : []),
        ],
        assigneeUid: inquiry?.assigneeUid ?? null,
        autoReplyState: inquiry?.autoReplyState ?? 'NOT_REQUESTED',
        version:
          z
            .number()
            .int()
            .nonnegative()
            .parse(inquiry?.version ?? 0) + 1,
        schemaVersion: 1,
      })
    })
  }
}
