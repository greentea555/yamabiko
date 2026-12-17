import { z } from 'zod'
import { DEFAULTS } from './defaults'
import { replyAssessmentSchema } from './auto-reply'

export const categorySchema = z.enum([
  'JOIN',
  'VISIT',
  'QUESTION',
  'MEMBER',
  'ORGANIZATION',
  'MEDIA',
  'SALES',
  'SPAM',
  'OTHER',
  'UNKNOWN',
])
export type Category = z.infer<typeof categorySchema>

export const CATEGORY_LABELS: Record<Category, string> = {
  JOIN: '入会希望',
  VISIT: '見学・体験',
  QUESTION: '一般的な質問',
  MEMBER: '会員からの連絡',
  ORGANIZATION: '他団体',
  MEDIA: '取材・掲載',
  SALES: '営業・広告',
  SPAM: '迷惑メール',
  OTHER: 'その他',
  UNKNOWN: '判断不能',
}

export const classificationSchema = z.strictObject({
  category: categorySchema,
  replyAssessment: replyAssessmentSchema.nullable().optional(),
  confidence: z.number().min(0).max(1),
  summary: z
    .string()
    .min(1)
    .refine((value) => [...value].length <= 100, '要約は100文字以内です'),
  senderName: z.string().trim().min(1).max(200).nullable(),
  requiresHumanReview: z.boolean(),
  reason: z.string().trim().min(1).max(1000),
})
export type Classification = z.infer<typeof classificationSchema>
export type ReviewReason =
  | 'INVALID_AI_OUTPUT'
  | 'HUMAN_REVIEW_REQUESTED'
  | 'LOW_CONFIDENCE'
  | 'AMBIGUOUS_CONTENT'
export type ClassificationReview =
  | {
      needsReview: true
      reasons: ReviewReason[]
      classification: Classification | null
    }
  | { needsReview: false; reasons: []; classification: Classification }

// 分類結果だけの確認判定。falseでも送信許可を意味しない。
export function reviewClassification(
  input: unknown,
  minConfidence: number = DEFAULTS.minConfidence,
): ClassificationReview {
  z.number().min(0).max(1).parse(minConfidence)
  const parsed = classificationSchema.safeParse(input)
  if (!parsed.success) {
    return {
      needsReview: true,
      reasons: ['INVALID_AI_OUTPUT'],
      classification: null,
    }
  }
  const result = parsed.data
  const reasons: ReviewReason[] = []
  if (result.requiresHumanReview) reasons.push('HUMAN_REVIEW_REQUESTED')
  if (result.confidence < minConfidence) reasons.push('LOW_CONFIDENCE')
  if (result.category === 'UNKNOWN' || result.category === 'OTHER')
    reasons.push('AMBIGUOUS_CONTENT')
  if (reasons.length)
    return { needsReview: true, reasons, classification: result }
  return { needsReview: false, reasons: [], classification: result }
}
