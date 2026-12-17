import {
  DEFAULTS,
  reviewClassification,
  type Classification,
  type AutoReplyTemplate,
  eligibleReply,
} from '@yamabiko/domain'
import type { InboundService } from '@yamabiko/firestore'
import { GeminiError, type GeminiPort } from './gemini'
import { GmailError, type GmailPort } from './gmail'
import type { SyncStore } from './sync-store'

export async function executeWorker(input: {
  gmail: GmailPort
  inbound: InboundService
  sync: SyncStore
  organizationEmail: string
  now: () => Date
  geminiEnabled?: boolean
  gemini?: GeminiPort
  modelId?: string
  location?: string
  autoReplyTemplate?: AutoReplyTemplate | null
  minConfidence?: number
}) {
  const { gmail, inbound, sync, now } = input
  const start = now().getTime()
  let completed = 0
  let pages = 0
  let candidates = 0
  if (!(await inbound.checkDiscoveryAllowed()))
    return { state: 'PAUSED', completed, pages }
  const profile = await gmail.profile()
  if (
    profile.emailAddress.toLowerCase() !== input.organizationEmail.toLowerCase()
  )
    throw new Error('MAILBOX_MISMATCH')
  // 最大2ページ、50候補、約4分。カーソルを保存して次の実行へ渡す。
  for (let step = 0; step < 54 && now().getTime() - start < 240000; step++) {
    if (!(await inbound.checkDiscoveryAllowed()))
      return { state: 'PAUSED', completed, pages }
    const state = await sync.sync()
    if (!state.pending) {
      if (pages >= 2) break
      const pageReservation = await sync.reserveDiscovery('page')
      if (!pageReservation) {
        await inbound.checkDiscoveryAllowed('DISCOVERY_LIMIT')
        return { state: 'PAUSED', completed, pages }
      }
      try {
        const page = await gmail.history(state.historyId, state.pageToken)
        await sync.savePage(state.version, page, pageReservation.dayKey)
        pages++
        if (!page.ids.length && !page.nextPageToken) {
          await sync.advance(state.version + 1)
          break
        }
      } catch (error) {
        const reason =
          error instanceof GmailError && error.code === 'GMAIL_NOT_FOUND'
            ? 'HISTORY_EXPIRED'
            : error instanceof GmailError &&
                error.code === 'HISTORY_PAGE_TOO_LARGE'
              ? error.code
              : null
        if (
          error instanceof Error &&
          error.message === 'API_RESPONSE_TOO_LARGE'
        ) {
          await inbound.checkDiscoveryAllowed('HISTORY_PAGE_TOO_LARGE')
          return { state: 'PAUSED', completed, pages }
        }
        if (!reason) throw error
        await inbound.checkDiscoveryAllowed(reason)
        return { state: 'PAUSED', completed, pages }
      }
      continue
    }
    const messageId = state.pending.ids[state.pending.index]
    if (!messageId) {
      await sync.advance(state.version)
      continue
    }
    if (candidates >= 50) break
    candidates++
    if (!(await sync.reserveDiscovery('candidate'))) {
      await inbound.checkDiscoveryAllowed('DISCOVERY_LIMIT')
      return { state: 'PAUSED', completed, pages }
    }
    if (await sync.hasMessage(messageId)) {
      await sync.advance(state.version)
      continue
    }
    let meta
    try {
      meta = await gmail.metadata(messageId)
    } catch (error) {
      if (!(error instanceof GmailError) || error.code !== 'GMAIL_NOT_FOUND')
        throw error
      // 削除済みでも黙って欠測を消さない。現在位置を保ったまま管理者確認へ。
      await inbound.checkDiscoveryAllowed('MESSAGE_UNAVAILABLE')
      return { state: 'PAUSED', completed, pages }
    }
    const kind = meta.labelIds.includes('SENT')
      ? 'SENT'
      : meta.labelIds.includes('DRAFT')
        ? 'DRAFT'
        : 'INBOUND'
    const admitted = await inbound.reserveInboundSlot({
      messageId,
      threadId: meta.threadId,
      receivedAt: new Date(Number(meta.internalDate)),
      kind,
    })
    if (admitted === 'PAUSED') return { state: 'PAUSED', completed, pages }
    if (admitted === 'IGNORED') {
      await sync.advance(state.version)
      continue
    }
    const permission = await inbound.getProcessingPermission(messageId)
    if (!permission.allowed) return { state: 'PAUSED', completed, pages }
    const excluded =
      meta.labelIds.includes('SPAM') || meta.labelIds.includes('TRASH')
    const content = excluded
      ? { subject: '', textBody: '', reviewReason: 'SPAM_OR_TRASH' }
      : !(await sync.reserveBodyAttempt(messageId))
        ? {
            subject: '本文の取得を確認してください',
            textBody: '',
            reviewReason: 'BODY_ATTEMPTS_EXHAUSTED',
          }
        : await gmail.content(messageId)
    let suppressAutoReply = permission.suppressAutoReply
    let classification: Classification | null = null
    let reviewReasons: string[] = []
    let aiUsage: {
      promptTokens: number | null
      outputTokens: number | null
    } | null = null
    let aiAttemptState: 'COMPLETED' | 'FAILED' | 'UNKNOWN' | null = null
    if (!excluded && content.reviewReason === 'AI_NOT_CONNECTED') {
      if (!input.geminiEnabled || !input.gemini) {
        reviewReasons = ['AI_DISABLED']
      } else if (
        [...content.textBody].length > DEFAULTS.classificationMaxInputCodePoints
      ) {
        reviewReasons = ['AI_INPUT_TOO_LARGE']
      } else {
        const latestPermission =
          await inbound.getProcessingPermission(messageId)
        if (!latestPermission.allowed)
          return { state: 'PAUSED', completed, pages }
        suppressAutoReply ||= latestPermission.suppressAutoReply
        const attempt = await sync.reserveClassificationAttempt(
          messageId,
          DEFAULTS.dailyAiAttempts,
        )
        if (attempt === 'PAUSED') return { state: 'PAUSED', completed, pages }
        if (attempt === 'BUDGET_EXHAUSTED') {
          reviewReasons = ['AI_BUDGET_EXHAUSTED']
        } else if (attempt === 'UNKNOWN' || attempt === 'PREVIOUS_FAILURE') {
          reviewReasons = ['AI_RESULT_UNKNOWN']
          aiAttemptState = 'UNKNOWN'
        } else {
          try {
            const result = await input.gemini.classify({
              subject: content.subject,
              textBody: content.textBody,
              modelId: input.modelId ?? 'gemini-3.1-flash-lite',
              location: input.location ?? 'global',
              ...(input.autoReplyTemplate
                ? { selectionPrompt: input.autoReplyTemplate.selectionPrompt }
                : {}),
            })
            const review = reviewClassification(
              result.classification,
              input.minConfidence ?? DEFAULTS.minConfidence,
            )
            classification = review.classification
            reviewReasons = [...review.reasons]
            if (
              input.autoReplyTemplate &&
              !eligibleReply(classification?.replyAssessment, content.textBody)
            )
              reviewReasons.push('AUTO_REPLY_REVIEW')
            aiUsage = result.usage
            aiAttemptState = 'COMPLETED'
          } catch (error) {
            reviewReasons = [
              error instanceof GeminiError &&
              error.code === 'GEMINI_INVALID_RESPONSE'
                ? 'INVALID_AI_OUTPUT'
                : 'AI_ERROR',
            ]
            aiAttemptState = 'FAILED'
          }
        }
      }
    } else if (!excluded) {
      reviewReasons = [content.reviewReason]
    }
    await sync.saveMessage(
      meta,
      content,
      excluded,
      suppressAutoReply,
      classification,
      reviewReasons,
      aiUsage,
      aiAttemptState,
      input.autoReplyTemplate?.version ?? null,
    )
    await sync.advance(state.version)
    completed++
  }
  return { state: 'YIELDED', completed, pages }
}
