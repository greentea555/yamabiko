import { z } from 'zod'
import type { HttpTransport } from '@yamabiko/firestore'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const historyId = z.string().regex(/^\d+$/)
const header = z.object({ name: z.string(), value: z.string() })
const metadata = z.object({
  id,
  threadId: id,
  internalDate: z.string().regex(/^\d+$/),
  labelIds: z.array(z.string()).default([]),
})
export type MailMetadata = z.infer<typeof metadata>
export type MailContent = {
  subject: string
  textBody: string
  reviewReason: string
}
export type HistoryPage = {
  historyEvents: number
  ids: string[]
  historyId: string
  nextPageToken: string | null
}
export interface GmailPort {
  profile(): Promise<{ emailAddress: string; historyId: string }>
  history(
    startHistoryId: string,
    pageToken: string | null,
  ): Promise<HistoryPage>
  metadata(messageId: string): Promise<MailMetadata>
  content(messageId: string): Promise<MailContent>
}
export class GmailError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

// Gmailの変更・送信APIはこのアダプターに持たせない。
export class GmailReader implements GmailPort {
  constructor(
    private readonly transport: HttpTransport,
    private readonly token: () => string,
    private readonly decode: (base64url: string) => string,
  ) {}
  private async get(path: string): Promise<unknown> {
    const token = this.token()
    if (!token) throw new GmailError('MISSING_TOKEN')
    const response = await this.transport.request({
      url: `https://gmail.googleapis.com/gmail/v1/users/me/${path}`,
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    })
    if (response.status === 404) throw new GmailError('GMAIL_NOT_FOUND')
    if (response.status !== 200)
      throw new GmailError(`GMAIL_HTTP_${response.status}`)
    return response.body
  }
  async profile() {
    return z
      .object({ emailAddress: z.email(), historyId })
      .parse(await this.get('profile?fields=emailAddress,historyId'))
  }
  async history(start: string, pageToken: string | null): Promise<HistoryPage> {
    historyId.parse(start)
    const suffix = pageToken
      ? `&pageToken=${encodeURIComponent(pageToken)}`
      : ''
    const result = z
      .object({
        historyId,
        nextPageToken: z.string().max(4096).optional(),
        history: z
          .array(
            z.object({
              messagesAdded: z
                .array(z.object({ message: z.object({ id }) }))
                .optional(),
            }),
          )
          .max(25)
          .default([]),
      })
      .parse(
        await this.get(
          `history?startHistoryId=${start}&maxResults=25&historyTypes=messageAdded&fields=historyId,nextPageToken,history(messagesAdded(message(id)))${suffix}`,
        ),
      )
    // history一行に多数のIDが含まれる場合も、全件を無制限に処理しない。
    const ids = result.history.flatMap(
      (entry) => entry.messagesAdded?.map((entry) => entry.message.id) ?? [],
    )
    if (ids.length > 25) throw new GmailError('HISTORY_PAGE_TOO_LARGE')
    return {
      historyEvents: result.history.length,
      ids: [...new Set(ids)],
      historyId: result.historyId,
      nextPageToken: result.nextPageToken ?? null,
    }
  }
  async metadata(messageId: string) {
    id.parse(messageId)
    const result = metadata.parse(
      await this.get(
        `messages/${messageId}?format=metadata&fields=id,threadId,internalDate,labelIds`,
      ),
    )
    if (result.id !== messageId) throw new GmailError('MESSAGE_ID_MISMATCH')
    return result
  }
  async content(messageId: string): Promise<MailContent> {
    id.parse(messageId)
    const raw = z
      .object({ id, payload: z.unknown() })
      .parse(
        await this.get(`messages/${messageId}?format=full&fields=id,payload`),
      )
    if (raw.id !== messageId) throw new GmailError('MESSAGE_ID_MISMATCH')
    const part = z.object({
      mimeType: z.string(),
      filename: z.string().default(''),
      headers: z.array(header).default([]),
      body: z
        .object({
          data: z.string().optional(),
          size: z.number().int().nonnegative().optional(),
        })
        .optional(),
      parts: z.array(z.unknown()).optional(),
    })
    const root = part.parse(raw.payload)
    const subject = (
      root.headers.find((h) => h.name.toLowerCase() === 'subject')?.value ??
      '件名なし'
    ).slice(0, 500)
    const pending: unknown[] = [root]
    const texts: string[] = []
    let bytes = 0
    for (let n = 0; pending.length && n < 100; n++) {
      const current = part.parse(pending.shift())
      if (current.filename) continue
      if (current.mimeType === 'text/plain' && current.body?.data) {
        bytes += Math.ceil((current.body.data.length * 3) / 4)
        if (bytes > 102400)
          return { subject, textBody: '', reviewReason: 'BODY_TOO_LARGE' }
        texts.push(this.decode(current.body.data))
      }
      if (pending.length + (current.parts?.length ?? 0) > 100)
        return { subject, textBody: '', reviewReason: 'MIME_TOO_COMPLEX' }
      pending.push(...(current.parts ?? []))
    }
    if (pending.length)
      return { subject, textBody: '', reviewReason: 'MIME_TOO_COMPLEX' }
    // HTMLしかない本文は表示・実行せず確認待ち。添付取得と外部URLアクセスは行わない。
    return {
      subject,
      textBody: texts.join('\n'),
      reviewReason: texts.length
        ? 'AI_NOT_CONNECTED'
        : 'PLAIN_TEXT_UNAVAILABLE',
    }
  }
}
