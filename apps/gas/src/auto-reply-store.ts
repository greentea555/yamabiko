import { z } from 'zod'
import {
  autoReplyTemplateSchema,
  eligibleReply,
  renderAutoReply,
  getJstDayKey,
} from '@yamabiko/domain'
import type { TransactionStore } from '@yamabiko/firestore'
import {
  canonicalSender,
  type PreparedReply,
  type ReplySource,
} from './reply-gmail'
const record = z.record(z.string(), z.unknown())
const jobSchema = z
  .object({
    kind: z.literal('AUTO'),
    inquiryId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
    replyToMessageId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
    baseVersion: z.number().int().positive(),
    templateVersion: z.number().int().positive(),
    body: z.string().min(1).max(12000),
    state: z.enum(['QUEUED', 'HELD', 'SENDING', 'SENT', 'UNKNOWN', 'DRY_RUN']),
  })
  .passthrough()
export class AutoReplyStore {
  constructor(
    private readonly db: TransactionStore,
    private readonly now: () => Date,
  ) {}
  async job(id: string) {
    return this.db.run(async (tx) =>
      jobSchema.parse(await tx.get(`outbox/${id}`)),
    )
  }
  async hold(id: string, code: string) {
    await this.db.run(async (tx) => {
      const job = jobSchema.parse(await tx.get(`outbox/${id}`))
      const inquiry = record.parse(await tx.get(`inquiries/${job.inquiryId}`))
      if (job.state !== 'QUEUED') return
      tx.set(`outbox/${id}`, {
        ...job,
        state: 'HELD',
        errorCode: code,
        updatedAt: this.now(),
      })
      tx.set(`inquiries/${job.inquiryId}`, {
        ...inquiry,
        autoReplyState: 'HELD',
        needsReview: true,
        reviewReasons: [
          ...(Array.isArray(inquiry.reviewReasons)
            ? inquiry.reviewReasons
            : []),
          code,
        ],
      })
      tx.set(`auditEvents/hold-${id}`, {
        action: 'AUTO_REPLY_HELD',
        target: id,
        code,
        at: this.now(),
      })
    })
  }
  async reserve(
    id: string,
    source: ReplySource,
    organization: string,
    dryRun: boolean,
  ): Promise<PreparedReply | null> {
    return this.db.run(async (tx) => {
      const job = jobSchema.parse(await tx.get(`outbox/${id}`))
      if (job.state !== 'QUEUED') return null
      const inquiry = record.parse(await tx.get(`inquiries/${job.inquiryId}`))
      const message = record.parse(
        await tx.get(`messages/${job.replyToMessageId}`),
      )
      const template = autoReplyTemplateSchema.parse(
        await tx.get('settings/autoReply'),
      )
      const control = record.parse(await tx.get('processingControl/inbound'))
      const settings = record.parse(await tx.get('settings/automation'))
      const marker = z
        .object({ dayKey: z.string() })
        .parse(await tx.get('workerState/outboundBudget'))
      const now = this.now()
      const dayKey = getJstDayKey(now)
      const usageRaw = await tx.get(`dailyOutboundUsage/${dayKey}`)
      const senderKey = [...canonicalSender(source.to)]
        .map((char) => char.charCodeAt(0).toString(16).padStart(2, '0'))
        .join('')
      const cooldownRaw = await tx.get(`autoReplySenders/${senderKey}`)
      if (marker.dayKey > dayKey || (marker.dayKey === dayKey && !usageRaw))
        throw new Error('OUTBOUND_BUDGET_MISSING')
      const usage = z
        .object({ recipients: z.number().int().min(0).max(80) })
        .parse(usageRaw ?? { recipients: 0 })
      const classification = record.parse(message.aiResult)
      const assessment = eligibleReply(
        classification.replyAssessment,
        z.string().parse(message.textBody),
      )
      if (
        !assessment?.recipientName ||
        classification.requiresHumanReview !== false ||
        typeof classification.confidence !== 'number' ||
        classification.confidence < 0.9 ||
        !['JOIN', 'VISIT'].includes(String(classification.category))
      )
        throw new Error('AUTO_REPLY_REVIEW')
      if (
        !['RUNNING', 'LIMIT_REACHED'].includes(String(control.state)) ||
        control.dayKey !== dayKey
      )
        throw new Error('INBOUND_PAUSED')
      if (
        !(settings.activationAt instanceof Date) ||
        !(message.internalDate instanceof Date) ||
        message.internalDate < settings.activationAt ||
        message.suppressAutoReply === true ||
        (control.autoReplySuppressedUntil instanceof Date &&
          message.internalDate <= control.autoReplySuppressedUntil)
      )
        throw new Error('BACKLOG_IMPORT')
      if (
        inquiry.version !== job.baseVersion ||
        inquiry.version !== 1 ||
        inquiry.needsReview !== false ||
        inquiry.latestMessageId !== job.replyToMessageId ||
        inquiry.pendingSendId ||
        inquiry.lastOutboundAt
      )
        throw new Error('THREAD_CHANGED')
      if (
        template.version !== job.templateVersion ||
        renderAutoReply(template, assessment.recipientName, now) !== job.body
      )
        throw new Error('TEMPLATE_CHANGED')
      if (cooldownRaw) {
        const cooldown = z.object({ reservedAt: z.date() }).parse(cooldownRaw)
        if (now.getTime() - cooldown.reservedAt.getTime() < 24 * 3600000)
          throw new Error('SENDER_COOLDOWN')
      }
      if (usage.recipients >= 80) throw new Error('OUTBOUND_LIMIT')
      const prepared: PreparedReply = {
        ...source,
        from: organization,
        threadId: job.inquiryId,
        body: job.body,
        rfcMessageId: `<yamabiko.${id}@${organization.slice(organization.lastIndexOf('@') + 1)}>`,
      }
      const state = dryRun ? 'DRY_RUN' : 'SENDING'
      tx.set(`outbox/${id}`, {
        ...job,
        ...prepared,
        state,
        attemptId: id,
        attemptedAt: now,
        dayKey,
        reconciliationAttempts: 0,
        recoveryPending: !dryRun,
      })
      tx.set(`inquiries/${job.inquiryId}`, {
        ...inquiry,
        autoReplyState: state,
        pendingSendId: dryRun ? null : id,
      })
      if (!dryRun) {
        tx.set('workerState/outboundBudget', { dayKey })
        tx.set(`dailyOutboundUsage/${dayKey}`, {
          recipients: usage.recipients + 1,
        })
        tx.set(`autoReplySenders/${senderKey}`, {
          reservedAt: now,
          outboxId: id,
        })
      }
      tx.set(`auditEvents/reserve-${id}`, {
        action: state,
        target: id,
        at: now,
      })
      return dryRun ? null : prepared
    })
  }
  async unknown(id: string) {
    await this.db.run(async (tx) => {
      const job = jobSchema.parse(await tx.get(`outbox/${id}`))
      const inquiry = record.parse(await tx.get(`inquiries/${job.inquiryId}`))
      if (!['SENDING', 'UNKNOWN'].includes(job.state)) return
      tx.set(`outbox/${id}`, {
        ...job,
        state: 'UNKNOWN',
        errorCode: 'SEND_OUTCOME_UNKNOWN',
      })
      tx.set(`inquiries/${job.inquiryId}`, {
        ...inquiry,
        autoReplyState: 'UNKNOWN',
        needsReview: true,
      })
    })
  }
  async reserveReconciliation(id: string): Promise<PreparedReply | null> {
    return this.db.run(async (tx) => {
      const job = jobSchema.parse(await tx.get(`outbox/${id}`))
      if (!['SENDING', 'UNKNOWN'].includes(job.state)) return null
      const attempts = z
        .number()
        .int()
        .min(0)
        .max(3)
        .parse(job.reconciliationAttempts ?? 0)
      if (
        attempts >= 3 ||
        (job.lastReconciledAt instanceof Date &&
          this.now().getTime() - job.lastReconciledAt.getTime() < 30 * 60000)
      )
        return null
      const prepared = z
        .object({
          to: z.string(),
          from: z.string(),
          threadId: z.string(),
          body: z.string(),
          rfcMessageId: z.string(),
          subject: z.string(),
          inReplyTo: z.string(),
          references: z.string(),
        })
        .parse(job)
      tx.set(`outbox/${id}`, {
        ...job,
        state: 'UNKNOWN',
        reconciliationAttempts: attempts + 1,
        recoveryPending: attempts + 1 < 3,
        lastReconciledAt: this.now(),
      })
      return prepared
    })
  }
  async sent(id: string, gmailId: string) {
    await this.db.run(async (tx) => {
      const job = jobSchema.parse(await tx.get(`outbox/${id}`))
      const inquiry = record.parse(await tx.get(`inquiries/${job.inquiryId}`))
      const existing = await tx.get(`messages/${gmailId}`)
      if (job.state === 'SENT') return
      if (
        !['SENDING', 'UNKNOWN'].includes(job.state) ||
        inquiry.pendingSendId !== id ||
        existing
      )
        throw new Error('SEND_STATE_CONFLICT')
      const at = z.date().parse(job.attemptedAt)
      tx.set(
        `messages/${gmailId}`,
        {
          inquiryId: job.inquiryId,
          direction: 'OUTBOUND',
          textBody: job.body,
          subject: job.subject,
          internalDate: at,
          outboxId: id,
          templateVersion: job.templateVersion,
        },
        true,
      )
      tx.set(`outbox/${id}`, {
        ...job,
        state: 'SENT',
        recoveryPending: false,
        gmailMessageId: gmailId,
        errorCode: null,
        confirmedAt: this.now(),
      })
      tx.set(`inquiries/${job.inquiryId}`, {
        ...inquiry,
        version: z.number().int().positive().parse(inquiry.version) + 1,
        autoReplyState: 'SENT',
        pendingSendId: null,
        lastOutboundAt: at,
        firstResponseAt: inquiry.firstResponseAt ?? at,
        status:
          inquiry.version === job.baseVersion ? 'AUTO_REPLIED' : inquiry.status,
      })
      tx.set(`auditEvents/sent-${id}`, {
        action: 'AUTO_REPLY_SENT',
        target: id,
        at: this.now(),
      })
    })
  }
}
