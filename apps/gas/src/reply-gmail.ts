import { z } from 'zod'
import type { HttpTransport } from '@yamabiko/firestore'

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/)
const messageSchema = z.object({
  id: idSchema,
  threadId: idSchema,
  labelIds: z.array(z.string()),
  payload: z.object({
    headers: z
      .array(z.object({ name: z.string(), value: z.string().max(8000) }))
      .max(100),
  }),
})
type HeaderMessage = z.infer<typeof messageSchema>
export type ReplySource = {
  to: string
  subject: string
  inReplyTo: string
  references: string
}
export type PreparedReply = ReplySource & {
  threadId: string
  from: string
  body: string
  rfcMessageId: string
}
export interface ReplyGmailPort {
  source(
    threadId: string,
    messageId: string,
    organization: string,
  ): Promise<ReplySource>
  send(reply: PreparedReply): Promise<string>
  reconcile(reply: PreparedReply): Promise<string | null>
}
function header(message: HeaderMessage, name: string): string {
  const values = message.payload.headers.filter(
    (h) => h.name.toLowerCase() === name.toLowerCase(),
  )
  if (values.length > 1) throw new Error('AMBIGUOUS_HEADERS')
  return values[0]?.value ?? ''
}
// 自動返信では単一のASCII addr-spec / 表示名<addr-spec>だけを許可する。
// グループ・複数宛先・quoted local part等は誤解釈せず担当者確認へ送る。
export function singleMailbox(value: string): string {
  if (/[\r\n\x00-\x1f]/.test(value)) throw new Error('UNSAFE_ADDRESS')
  const match = /^(?:([^<>]*)<([^<>]+)>|([^<>]+))$/.exec(value.trim())
  const display = match?.[1]?.trim() ?? ''
  if (display && !/^"[^"\\]*"$/.test(display) && /[,;:@"\\]/.test(display))
    throw new Error('UNSAFE_ADDRESS')
  const address = match?.[2] ?? match?.[3] ?? ''
  if (
    !/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(
      address,
    ) ||
    address.length > 254 ||
    address.includes('..') ||
    address.startsWith('.') ||
    address.includes('.@')
  )
    throw new Error('UNSAFE_ADDRESS')
  return address.toLowerCase()
}
export function canonicalSender(address: string): string {
  const at = address.lastIndexOf('@')
  const domain = address.slice(at + 1).replace(/^googlemail\.com$/, 'gmail.com')
  let local = address.slice(0, at).replace(/\+.*/, '')
  if (domain === 'gmail.com') local = local.replace(/\./g, '')
  return `${local}@${domain}`
}
const rfcId = /^<[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+>$/
export function buildReplyMime(
  reply: PreparedReply,
  encode: (text: string) => string,
): string {
  if (
    singleMailbox(reply.from) !== reply.from ||
    singleMailbox(reply.to) !== reply.to ||
    /[\r\n\x00-\x1f]/.test(reply.subject) ||
    !rfcId.test(reply.inReplyTo) ||
    !rfcId.test(reply.rfcMessageId)
  )
    throw new Error('UNSAFE_MIME')
  const refs = reply.references.split(/ +/).filter(Boolean)
  if (refs.length > 20 || !refs.every((value) => rfcId.test(value)))
    throw new Error('UNSAFE_MIME')
  const chars = [...reply.subject]
  const words: string[] = []
  for (let i = 0; i < chars.length; i += 15)
    words.push(`=?UTF-8?B?${encode(chars.slice(i, i + 15).join(''))}?=`)
  return [
    `From: ${reply.from}`,
    `Reply-To: ${reply.from}`,
    `To: ${reply.to}`,
    `Subject: ${/^[\x20-\x7e]*$/.test(reply.subject) ? reply.subject : words.join('\r\n ')}`,
    `Message-ID: ${reply.rfcMessageId}`,
    `In-Reply-To: ${reply.inReplyTo}`,
    `References: ${refs.join('\r\n ')}`,
    'Auto-Submitted: auto-replied',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encode(reply.body.replace(/\r?\n/g, '\r\n'))
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '',
  ].join('\r\n')
}
export class ReplyGmail implements ReplyGmailPort {
  constructor(
    private readonly transport: HttpTransport,
    private readonly token: () => string,
    private readonly encode: (text: string) => string,
  ) {}
  private async get(path: string) {
    const response = await this.transport.request({
      url: `https://gmail.googleapis.com/gmail/v1/users/me/${path}`,
      method: 'GET',
      headers: { Authorization: `Bearer ${this.token()}` },
    })
    if (response.status !== 200) throw new Error('REPLY_GMAIL_READ_FAILED')
    return response.body
  }
  async source(
    threadId: string,
    messageId: string,
    organization: string,
  ): Promise<ReplySource> {
    idSchema.parse(threadId)
    idSchema.parse(messageId)
    const thread = z
      .object({ id: idSchema, messages: z.array(messageSchema).max(20) })
      .parse(
        await this.get(
          `threads/${threadId}?format=metadata&fields=id,messages(id,threadId,labelIds,payload(headers))`,
        ),
      )
    const message = thread.messages[0]
    // 新規スレッドの最初の1通だけ。未取り込みの追加受信・送信もここで止める。
    if (
      thread.id !== threadId ||
      thread.messages.length !== 1 ||
      !message ||
      message.id !== messageId ||
      message.threadId !== threadId ||
      message.labelIds.some((label) =>
        ['SENT', 'DRAFT', 'SPAM', 'TRASH'].includes(label),
      )
    )
      throw new Error('THREAD_CHANGED')
    if (header(message, 'In-Reply-To')) throw new Error('THREAD_CHANGED')
    const to = singleMailbox(header(message, 'From'))
    const replyTo = header(message, 'Reply-To')
    if (
      (replyTo && singleMailbox(replyTo) !== to) ||
      canonicalSender(to) === canonicalSender(organization) ||
      /(?:no.?reply|mailer-daemon|postmaster)@/i.test(to)
    )
      throw new Error('UNSAFE_RECIPIENT')
    if (
      header(message, 'List-Id') ||
      /bulk|list|junk/i.test(header(message, 'Precedence')) ||
      (header(message, 'Auto-Submitted') &&
        header(message, 'Auto-Submitted').toLowerCase() !== 'no') ||
      header(message, 'Return-Path').trim() === '<>'
    )
      throw new Error('AUTOMATED_SENDER')
    const auth = header(message, 'Authentication-Results')
    const domain = to.slice(to.lastIndexOf('@') + 1)
    if (
      !/^mx\.google\.com;/i.test(auth.trim()) ||
      !/\bdmarc=pass\b/i.test(auth) ||
      /\bheader\.from=([a-z0-9.-]+)/i.exec(auth)?.[1]?.toLowerCase() !== domain
    )
      throw new Error('SENDER_AUTH_UNVERIFIED')
    const inReplyTo = header(message, 'Message-ID')
    const subject = header(message, 'Subject')
    if (
      !rfcId.test(inReplyTo) ||
      subject.length > 500 ||
      /[\r\n\x00-\x1f]/.test(subject)
    )
      throw new Error('UNSAFE_HEADERS')
    const refs = header(message, 'References').trim()
    if (
      refs &&
      (!refs.split(/ +/).every((ref) => rfcId.test(ref)) ||
        refs.split(/ +/).length >= 20)
    )
      throw new Error('UNSAFE_HEADERS')
    return {
      to,
      subject,
      inReplyTo,
      references: refs ? `${refs} ${inReplyTo}` : inReplyTo,
    }
  }
  async send(reply: PreparedReply): Promise<string> {
    const raw = this.encode(buildReplyMime(reply, this.encode))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    const response = await this.transport.request({
      url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token()}` },
      body: JSON.stringify({ threadId: reply.threadId, raw }),
    })
    // エラー応答・応答解析失敗も保守的にUNKNOWN。送信APIは再試行しない。
    if (response.status !== 200) throw new Error('SEND_OUTCOME_UNKNOWN')
    const sent = z
      .object({ id: idSchema, threadId: idSchema })
      .parse(response.body)
    if (sent.threadId !== reply.threadId)
      throw new Error('SEND_OUTCOME_UNKNOWN')
    return sent.id
  }
  async reconcile(reply: PreparedReply): Promise<string | null> {
    const query = encodeURIComponent(
      `in:sent rfc822msgid:${reply.rfcMessageId}`,
    )
    const list = z
      .object({
        messages: z
          .array(z.object({ id: idSchema }))
          .max(2)
          .default([]),
        nextPageToken: z.string().optional(),
      })
      .parse(
        await this.get(
          `messages?q=${query}&maxResults=2&fields=messages(id),nextPageToken`,
        ),
      )
    if (list.nextPageToken || list.messages.length !== 1) return null
    const id = list.messages[0]?.id
    if (!id) return null
    const message = messageSchema.parse(
      await this.get(
        `messages/${id}?format=metadata&fields=id,threadId,labelIds,payload(headers)`,
      ),
    )
    if (
      message.id !== id ||
      message.threadId !== reply.threadId ||
      !message.labelIds.includes('SENT') ||
      header(message, 'Message-ID') !== reply.rfcMessageId ||
      singleMailbox(header(message, 'From')) !== reply.from ||
      singleMailbox(header(message, 'To')) !== reply.to ||
      header(message, 'In-Reply-To') !== reply.inReplyTo
    )
      return null
    return id
  }
}
