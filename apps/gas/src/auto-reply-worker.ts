import type { AutoReplyStore } from './auto-reply-store'
import type { ReplyGmailPort } from './reply-gmail'

const safeReasons = new Set([
  'THREAD_CHANGED',
  'UNSAFE_RECIPIENT',
  'AUTOMATED_SENDER',
  'SENDER_AUTH_UNVERIFIED',
  'UNSAFE_HEADERS',
  'UNSAFE_ADDRESS',
  'AMBIGUOUS_HEADERS',
  'OUTBOUND_LIMIT',
  'OUTBOUND_BUDGET_MISSING',
  'AUTO_REPLY_REVIEW',
  'INBOUND_PAUSED',
  'BACKLOG_IMPORT',
  'TEMPLATE_CHANGED',
  'MEETING_EXPIRED',
  'TEMPLATE_NOT_APPROVED',
  'SENDER_COOLDOWN',
])
export async function executeAutoReply(input: {
  id: string
  store: AutoReplyStore
  gmail: ReplyGmailPort
  organization: string
  dryRun: boolean
  enabled: boolean
}) {
  const { id, store, gmail } = input
  const job = await store.job(id)
  if (['SENDING', 'UNKNOWN'].includes(job.state)) {
    const reply = await store.reserveReconciliation(id)
    if (!reply) return
    try {
      const found = await gmail.reconcile(reply)
      if (found) await store.sent(id, found)
      else await store.unknown(id)
    } catch {
      await store.unknown(id)
    }
    return
  }
  if (job.state !== 'QUEUED') return
  if (!input.enabled) {
    await store.hold(id, 'AUTO_REPLY_DISABLED')
    return
  }
  let prepared
  try {
    const source = await gmail.source(
      job.inquiryId,
      job.replyToMessageId,
      input.organization,
    )
    prepared = await store.reserve(id, source, input.organization, input.dryRun)
  } catch (error) {
    await store.hold(
      id,
      error instanceof Error && safeReasons.has(error.message)
        ? error.message
        : 'AUTO_REPLY_CHECK_FAILED',
    )
    return
  }
  if (!prepared) return
  try {
    const gmailId = await gmail.send(prepared)
    await store.sent(id, gmailId)
  } catch {
    // 応答が失われた場合も、Gmail成功後にDB保存が失敗した場合も再送しない。
    await store.unknown(id)
  }
}
