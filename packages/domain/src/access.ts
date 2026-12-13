import { z } from 'zod'

export const accessGrantSchema = z.object({
  active: z.boolean(),
  role: z.enum(['ADMIN', 'OPERATOR', 'VIEWER']),
  boundUid: z.string().min(1).nullable(),
  displayName: z.string().min(1).max(100),
  version: z.number().int().min(1),
})
export type AccessGrant = z.infer<typeof accessGrantSchema>

export function hasAccess(grant: unknown, uid: string): boolean {
  const parsed = accessGrantSchema.safeParse(grant)
  return parsed.success && parsed.data.active && parsed.data.boundUid === uid
}
