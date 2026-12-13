import { z } from 'zod'
import { accessGrantSchema, getJstDayKey } from '@yamabiko/domain'
import type { Transaction, TransactionStore } from './store'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const controlSchema = z.object({
  state: z.enum(['RUNNING', 'LIMIT_REACHED', 'PAUSED']),
  dayKey: day,
  version: z.number().int().positive(),
  pauseEventId: z.string().nullable(),
  reason: z.string().nullable(),
  autoReplySuppressedUntil: z.date().nullable(),
  skipBefore: z.date().nullable(),
})
const settingsSchema = z.object({
  dailyInboundLimit: z.number().int().min(1).max(100),
  activationAt: z.date(),
})
const usageSchema = z.object({
  reservedCount: z.number().int().min(0).max(100),
})
const requestSchema = z.object({
  actorUid: z.string().min(1),
  actorEmail: z.email(),
  action: z.literal('RESUME'),
  pauseEventId: z.string().min(1),
  expectedVersion: z.number().int().positive(),
  resumeMode: z.enum(['BACKLOG', 'SKIP']),
  reason: z.string().trim().min(1).max(500),
  state: z.enum(['REQUESTED', 'APPLIED', 'REJECTED']),
})
type Control = z.infer<typeof controlSchema>
const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)

function projectStatus(
  tx: Transaction,
  control: Control,
  count: number,
  limit: number,
  now: Date,
) {
  tx.set('processingControl/inbound', control)
  tx.set('systemStatus/inbound', {
    ...control,
    reservedCount: count,
    dailyInboundLimit: limit,
    updatedAt: now,
  })
}

// 本文取得・AI呼出しはこの処理の成功後、別の段階で行う。
export class InboundService {
  constructor(
    private readonly store: TransactionStore,
    private readonly now: () => Date,
  ) {}

  // 候補を探す前にも日跨ぎ・停止を確定する。停止中はGmailを呼ばない。
  async checkDiscoveryAllowed(reasonToPause?: string) {
    return this.store.run(async (tx) => {
      const now = z.date().parse(this.now())
      const today = getJstDayKey(now)
      const control = controlSchema.parse(
        await tx.get('processingControl/inbound'),
      )
      const settings = settingsSchema.parse(await tx.get('settings/automation'))
      const previous = usageSchema.parse(
        await tx.get(`dailyUsage/${control.dayKey}`),
      )
      if (control.dayKey > today) throw new Error('CLOCK_MOVED_BACKWARDS')
      const current =
        control.dayKey === today
          ? previous
          : usageSchema.parse(
              (await tx.get(`dailyUsage/${today}`)) ?? { reservedCount: 0 },
            )
      const reason =
        reasonToPause ??
        (control.dayKey !== today &&
        (control.state === 'LIMIT_REACHED' ||
          previous.reservedCount >= settings.dailyInboundLimit)
          ? 'PREVIOUS_DAY_LIMIT'
          : null)
      if (control.state === 'PAUSED') {
        if (control.dayKey !== today) {
          tx.set(`dailyUsage/${today}`, current)
          projectStatus(
            tx,
            { ...control, dayKey: today },
            current.reservedCount,
            settings.dailyInboundLimit,
            now,
          )
        }
        return false
      }
      if (reason) {
        const eventId = `inbound-${control.version + 1}`
        const paused: Control = {
          ...control,
          state: 'PAUSED',
          dayKey: today,
          reason,
          pauseEventId: eventId,
          version: control.version + 1,
        }
        tx.set(
          `pauseEvents/${eventId}`,
          { reason, startedAt: now, version: paused.version },
          true,
        )
        tx.set(
          `coverageGaps/${eventId}`,
          { startedAt: now, endedAt: null, mode: null },
          true,
        )
        tx.set(
          `auditEvents/${eventId}`,
          { action: 'PAUSE_INBOUND', at: now, reason },
          true,
        )
        tx.set(`dailyUsage/${today}`, current)
        projectStatus(
          tx,
          paused,
          current.reservedCount,
          settings.dailyInboundLimit,
          now,
        )
        return false
      }
      if (control.dayKey !== today) {
        tx.set(`dailyUsage/${today}`, current)
        projectStatus(
          tx,
          { ...control, dayKey: today },
          current.reservedCount,
          settings.dailyInboundLimit,
          now,
        )
      }
      return true
    })
  }

  async reserveInboundSlot(input: {
    messageId: string
    threadId: string
    receivedAt: Date
    kind: 'INBOUND' | 'SENT' | 'DRAFT'
  }) {
    const messageId = idSchema.parse(input.messageId)
    const threadId = idSchema.parse(input.threadId)
    const receivedAt = z.date().parse(input.receivedAt)
    return this.store.run(async (tx) => {
      const now = z.date().parse(this.now())
      const today = getJstDayKey(now)
      const settings = settingsSchema.parse(await tx.get('settings/automation'))
      const control = controlSchema.parse(
        await tx.get('processingControl/inbound'),
      )
      if (control.dayKey > today) throw new Error('CLOCK_MOVED_BACKWARDS')
      const previous = usageSchema.parse(
        await tx.get(`dailyUsage/${control.dayKey}`),
      )
      const current =
        control.dayKey === today
          ? previous
          : usageSchema.parse(
              (await tx.get(`dailyUsage/${today}`)) ?? { reservedCount: 0 },
            )
      const existing = await tx.get(`inboundReservations/${messageId}`)
      if (input.kind !== 'INBOUND' || receivedAt < settings.activationAt)
        return 'IGNORED' as const
      if (
        control.state === 'LIMIT_REACHED' &&
        previous.reservedCount < settings.dailyInboundLimit
      )
        throw new Error('INCONSISTENT_CONTROL')
      if (control.state === 'PAUSED') {
        if (control.dayKey !== today) {
          tx.set(`dailyUsage/${today}`, current)
          projectStatus(
            tx,
            { ...control, dayKey: today },
            current.reservedCount,
            settings.dailyInboundLimit,
            now,
          )
        }
        return 'PAUSED' as const
      }
      const crossedLimit =
        control.dayKey !== today &&
        (control.state === 'LIMIT_REACHED' ||
          previous.reservedCount >= settings.dailyInboundLimit)
      if (
        crossedLimit ||
        (!existing &&
          !(control.skipBefore && receivedAt <= control.skipBefore) &&
          current.reservedCount >= settings.dailyInboundLimit)
      ) {
        const eventId = `inbound-${control.version + 1}`
        const reason = crossedLimit ? 'PREVIOUS_DAY_LIMIT' : 'DAILY_LIMIT'
        const paused: Control = {
          ...control,
          dayKey: today,
          state: 'PAUSED',
          version: control.version + 1,
          pauseEventId: eventId,
          reason,
        }
        tx.set(`dailyUsage/${today}`, current)
        tx.set(
          `pauseEvents/${eventId}`,
          { reason, startedAt: now, version: paused.version },
          true,
        )
        tx.set(
          `coverageGaps/${eventId}`,
          { startedAt: now, endedAt: null, mode: null },
          true,
        )
        tx.set(
          `auditEvents/${eventId}`,
          { action: 'PAUSE_INBOUND', at: now, reason },
          true,
        )
        projectStatus(
          tx,
          paused,
          current.reservedCount,
          settings.dailyInboundLimit,
          now,
        )
        return 'PAUSED' as const
      }
      if (existing) return 'EXISTING' as const
      if (control.skipBefore && receivedAt <= control.skipBefore)
        return 'IGNORED' as const
      const count = current.reservedCount + 1
      const next: Control = {
        ...control,
        dayKey: today,
        state:
          count >= settings.dailyInboundLimit ? 'LIMIT_REACHED' : 'RUNNING',
        version: control.version + 1,
      }
      tx.set(
        `inboundReservations/${messageId}`,
        {
          threadId,
          dayKey: today,
          reservedAt: now,
          sourceReceivedAt: receivedAt,
          state: 'RESERVED',
          suppressAutoReply:
            !!control.autoReplySuppressedUntil &&
            receivedAt <= control.autoReplySuppressedUntil,
        },
        true,
      )
      tx.set(`dailyUsage/${today}`, { reservedCount: count })
      projectStatus(tx, next, count, settings.dailyInboundLimit, now)
      return 'RESERVED' as const
    })
  }

  // 予約済みでも外部処理の直前に呼ぶ。保存済みフラグだけで自動返信を許可しない。
  async getProcessingPermission(messageId: string) {
    idSchema.parse(messageId)
    return this.store.run(async (tx) => {
      const today = getJstDayKey(this.now())
      const control = controlSchema.parse(
        await tx.get('processingControl/inbound'),
      )
      const usage = usageSchema.parse(
        await tx.get(`dailyUsage/${control.dayKey}`),
      )
      const settings = settingsSchema.parse(await tx.get('settings/automation'))
      const reservation = z
        .object({ sourceReceivedAt: z.date(), suppressAutoReply: z.boolean() })
        .parse(await tx.get(`inboundReservations/${messageId}`))
      const allowed =
        control.dayKey <= today &&
        control.state !== 'PAUSED' &&
        !(
          control.dayKey !== today &&
          (control.state === 'LIMIT_REACHED' ||
            usage.reservedCount >= settings.dailyInboundLimit)
        )
      return {
        allowed,
        suppressAutoReply:
          !allowed ||
          reservation.suppressAutoReply ||
          (!!control.autoReplySuppressedUntil &&
            reservation.sourceReceivedAt <= control.autoReplySuppressedUntil),
      }
    })
  }

  async applyResumeRequest(requestId: string) {
    idSchema.parse(requestId)
    return this.store.run(async (tx) => {
      const now = z.date().parse(this.now())
      const today = getJstDayKey(now)
      const raw = z
        .record(z.string(), z.unknown())
        .parse(await tx.get(`controlRequests/${requestId}`))
      const request = requestSchema.parse(raw)
      if (request.state !== 'REQUESTED') return request.state
      const grant = accessGrantSchema.safeParse(
        await tx.get(`access/${request.actorEmail}`),
      )
      const control = controlSchema.parse(
        await tx.get('processingControl/inbound'),
      )
      const settings = settingsSchema.parse(await tx.get('settings/automation'))
      usageSchema.parse(await tx.get(`dailyUsage/${control.dayKey}`))
      const usageRaw = await tx.get(`dailyUsage/${today}`)
      if (control.dayKey > today) throw new Error('CLOCK_MOVED_BACKWARDS')
      const usage = usageSchema.parse(
        usageRaw ?? (control.dayKey < today ? { reservedCount: 0 } : null),
      )
      const pause = z
        .record(z.string(), z.unknown())
        .parse(await tx.get(`pauseEvents/${request.pauseEventId}`))
      const gap = z
        .record(z.string(), z.unknown())
        .parse(await tx.get(`coverageGaps/${request.pauseEventId}`))
      let rejection: string | null = null
      if (
        !grant.success ||
        !grant.data.active ||
        grant.data.role !== 'ADMIN' ||
        grant.data.boundUid !== request.actorUid
      )
        rejection = 'NOT_ADMIN'
      else if (
        control.state !== 'PAUSED' ||
        control.version !== request.expectedVersion ||
        control.pauseEventId !== request.pauseEventId
      )
        rejection = 'STALE_REQUEST'
      else if (usage.reservedCount >= settings.dailyInboundLimit)
        rejection = 'NO_CAPACITY'
      const state = rejection ? 'REJECTED' : 'APPLIED'
      tx.set(`controlRequests/${requestId}`, {
        ...raw,
        state,
        result: rejection ?? 'RESUMED',
        processedAt: now,
      })
      tx.set(
        `auditEvents/resume-${requestId}`,
        {
          action: 'RESUME_INBOUND',
          pauseEventId: request.pauseEventId,
          expectedVersion: request.expectedVersion,
          actorUid: request.actorUid,
          reason: request.reason,
          result: rejection ?? 'RESUMED',
          at: now,
        },
        true,
      )
      if (rejection) return state
      const next: Control = {
        ...control,
        state: 'RUNNING',
        dayKey: today,
        version: control.version + 1,
        pauseEventId: null,
        reason: null,
        autoReplySuppressedUntil: now,
        skipBefore: request.resumeMode === 'SKIP' ? now : control.skipBefore,
      }
      tx.set(`dailyUsage/${today}`, usage)
      tx.set(`pauseEvents/${request.pauseEventId}`, {
        ...pause,
        state: 'RESUMED',
        resumedAt: now,
        resumeMode: request.resumeMode,
        resumeReason: request.reason,
      })
      tx.set(`coverageGaps/${request.pauseEventId}`, {
        ...gap,
        endedAt: now,
        mode: request.resumeMode,
        pauseEventId: request.pauseEventId,
      })
      projectStatus(
        tx,
        next,
        usage.reservedCount,
        settings.dailyInboundLimit,
        now,
      )
      return state
    })
  }
}
