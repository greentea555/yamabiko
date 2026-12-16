import { z } from 'zod'

export const REPLY_BODY_LIMIT = 10000
export const replyDraftSchema = z.object({
  ownerUid: z.string().min(1),
  inquiryId: z.string().min(1),
  body: z.string().max(REPLY_BODY_LIMIT),
  baseVersion: z.number().int().positive(),
  revision: z.number().int().positive(),
})
export type ReplyDraft = z.infer<typeof replyDraftSchema>
export type ReplyDraftInput = Pick<
  ReplyDraft,
  'body' | 'baseVersion' | 'revision'
>
