import { z } from 'zod'
import {
  getJstDayKey,
  autoReplyTemplateSchema,
  eligibleReply,
  renderAutoReply,
  type Classification,
} from '@yamabiko/domain'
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
const aiUsageSchema = z.object({
  attempts: z.number().int().min(0).max(100),
  promptTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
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
  async reserveClassificationAttempt(messageId: string, dailyLimit: number) {
    z.number().int().min(1).max(100).parse(dailyLimit)
    return this.db.run(async (tx) => {
      const reservation = z
        .record(z.string(), z.unknown())
        .parse(await tx.get(`inboundReservations/${messageId}`))
      if (reservation.aiState === 'ATTEMPTED') return 'UNKNOWN' as const
      if (reservation.aiState === 'FAILED') return 'PREVIOUS_FAILURE' as const
      if (reservation.aiState === 'COMPLETED') return 'UNKNOWN' as const

      const dayKey = getJstDayKey(this.now())
      const control = z
        .object({
          state: z.enum(['RUNNING', 'LIMIT_REACHED', 'PAUSED']),
          dayKey: z.string(),
        })
        .parse(await tx.get('processingControl/inbound'))
      if (
        control.state === 'PAUSED' ||
        control.dayKey > dayKey ||
        (control.state === 'LIMIT_REACHED' && control.dayKey !== dayKey)
      )
        return 'PAUSED' as const
      const markerRaw = await tx.get('workerState/aiBudget')
      const marker =
        markerRaw === null
          ? null
          : z
              .object({ dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
              .parse(markerRaw)
      if (marker && marker.dayKey > dayKey)
        throw new Error('CLOCK_MOVED_BACKWARDS')
      const usageRaw = await tx.get(`dailyAiUsage/${dayKey}`)
      if (marker?.dayKey === dayKey && usageRaw === null)
        throw new Error('AI_USAGE_MISSING')
      const usage = aiUsageSchema.parse(
        usageRaw ?? {
          attempts: 0,
          promptTokens: 0,
          outputTokens: 0,
        },
      )
      if (usage.attempts >= dailyLimit) return 'BUDGET_EXHAUSTED' as const

      tx.set('workerState/aiBudget', { dayKey })
      tx.set(`dailyAiUsage/${dayKey}`, {
        ...usage,
        attempts: usage.attempts + 1,
      })
      tx.set(`inboundReservations/${messageId}`, {
        ...reservation,
        aiState: 'ATTEMPTED',
        aiDayKey: dayKey,
      })
      return 'RESERVED' as const
    })
  }
  async saveMessage(
    meta: MailMetadata,
    content: MailContent,
    excluded: boolean,
    suppressAutoReply: boolean,
    classification: Classification | null = null,
    reviewReasons: string[] = [],
    aiUsage: {
      promptTokens: number | null
      outputTokens: number | null
    } | null = null,
    aiAttemptState: 'COMPLETED' | 'FAILED' | 'UNKNOWN' | null = null,
    templateVersion: number | null = null,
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
      const template = autoReplyTemplateSchema.safeParse(
        await tx.get('settings/autoReply'),
      )
      const assessment = eligibleReply(
        classification?.replyAssessment,
        content.textBody,
      )
      let autoBody: string | null = null
      if (
        ['JOIN', 'VISIT'].includes(classification?.category ?? '') &&
        !inquiry &&
        !excluded &&
        !suppressAutoReply &&
        !reviewReasons.length &&
        assessment?.recipientName &&
        template.success &&
        template.data.version === templateVersion
      ) {
        try {
          autoBody = renderAutoReply(
            template.data,
            assessment.recipientName,
            this.now(),
          )
        } catch {
          /* 日程・承認不備では送信せず確認待ち。 */
        }
      }
      if (templateVersion !== null && !excluded && !autoBody)
        reviewReasons = [...reviewReasons, 'AUTO_REPLY_HELD']
      const aiDayKey =
        aiUsage && reservation.aiDayKey
          ? z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .parse(reservation.aiDayKey)
          : null
      const dailyAiUsage =
        aiDayKey && !excluded
          ? aiUsageSchema.parse(await tx.get(`dailyAiUsage/${aiDayKey}`))
          : null
      const receivedAt = z.coerce.date().parse(Number(meta.internalDate))
      const now = this.now()
      const messageNeedsReview =
        !excluded &&
        (!classification || reviewReasons.length > 0 || suppressAutoReply)
      const previousReviewReasons =
        inquiry?.needsReview === true && Array.isArray(inquiry.reviewReasons)
          ? inquiry.reviewReasons.filter(
              (reason): reason is string => typeof reason === 'string',
            )
          : []
      const currentReviewReasons = messageNeedsReview
        ? [
            ...reviewReasons,
            ...(!classification && reviewReasons.length === 0
              ? [content.reviewReason]
              : []),
            ...(suppressAutoReply ? ['BACKLOG_IMPORT'] : []),
          ]
        : []
      const combinedReviewReasons = [
        ...new Set([...previousReviewReasons, ...currentReviewReasons]),
      ]
      const messageReviewReason =
        currentReviewReasons[0] ??
        (excluded || content.reviewReason !== 'AI_NOT_CONNECTED'
          ? content.reviewReason
          : null)
      tx.set(
        `messages/${meta.id}`,
        {
          inquiryId: meta.threadId,
          direction: 'INBOUND',
          internalDate: receivedAt,
          textBody: content.textBody,
          subject: content.subject,
          processingState: excluded
            ? 'EXCLUDED'
            : messageNeedsReview
              ? 'REVIEW_REQUIRED'
              : 'CLASSIFIED',
          reviewReason: messageReviewReason,
          reviewReasons: currentReviewReasons,
          aiResult: classification,
          aiUsage,
          suppressAutoReply,
          schemaVersion: 1,
        },
        true,
      )
      tx.set(`inboundReservations/${meta.id}`, {
        ...reservation,
        state: excluded
          ? 'EXCLUDED'
          : messageNeedsReview
            ? 'REVIEW_REQUIRED'
            : 'COMPLETED',
        ...(aiAttemptState ? { aiState: aiAttemptState } : {}),
        completedAt: now,
      })
      if (excluded) return
      if (aiUsage && dailyAiUsage && aiDayKey) {
        tx.set(`dailyAiUsage/${aiDayKey}`, {
          ...dailyAiUsage,
          promptTokens: dailyAiUsage.promptTokens + (aiUsage.promptTokens ?? 0),
          outputTokens: dailyAiUsage.outputTokens + (aiUsage.outputTokens ?? 0),
        })
      }
      const lastInboundAt =
        inquiry?.lastInboundAt instanceof Date &&
        inquiry.lastInboundAt > receivedAt
          ? inquiry.lastInboundAt
          : receivedAt
      const needsReview = inquiry?.needsReview === true || messageNeedsReview
      if (autoBody && template.success)
        tx.set(
          `outbox/auto-${meta.id}`,
          {
            kind: 'AUTO',
            inquiryId: meta.threadId,
            replyToMessageId: meta.id,
            baseVersion: 1,
            templateVersion: template.data.version,
            body: autoBody,
            state: 'QUEUED',
            createdAt: now,
            attempts: 0,
          },
          true,
        )
      tx.set(`inquiries/${meta.threadId}`, {
        ...inquiry,
        subject: inquiry?.subject ?? content.subject,
        senderName: classification?.senderName ?? inquiry?.senderName ?? null,
        firstReceivedAt: inquiry?.firstReceivedAt ?? receivedAt,
        lastInboundAt,
        status: 'NEW',
        category:
          typeof inquiry?.category === 'string' &&
          inquiry.category !== 'UNKNOWN'
            ? inquiry.category
            : (classification?.category ?? inquiry?.category ?? 'UNKNOWN'),
        aiCategory: classification?.category ?? inquiry?.aiCategory ?? null,
        aiConfidence:
          classification?.confidence ?? inquiry?.aiConfidence ?? null,
        summary: classification?.summary ?? inquiry?.summary ?? '',
        needsReview,
        needsReviewSince: needsReview
          ? inquiry?.needsReview === true &&
            inquiry.needsReviewSince instanceof Date
            ? inquiry.needsReviewSince
            : now
          : null,
        reviewReasons: [...combinedReviewReasons],
        assigneeUid: inquiry?.assigneeUid ?? null,
        autoReplyState: autoBody
          ? 'QUEUED'
          : (inquiry?.autoReplyState ?? 'NOT_REQUESTED'),
        latestMessageId: meta.id,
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
