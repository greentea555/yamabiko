import { z } from 'zod'
import { DEFAULTS } from './defaults'

const admissionSchema = z.strictObject({
  state: z.enum(['RUNNING', 'LIMIT_REACHED', 'PAUSED']),
  reservedCount: z.number().int().min(0).max(100),
  limit: z.number().int().min(1).max(100),
  dayChanged: z.boolean(),
  alreadyReserved: z.boolean(),
})

export type AdmissionDecision =
  | {
      action: 'RESERVE'
      nextCount: number
      nextState: 'RUNNING' | 'LIMIT_REACHED'
    }
  | { action: 'EXISTING' }
  | {
      action: 'BLOCK'
      reason: 'INVALID_STATE' | 'PAUSED' | 'PREVIOUS_DAY_LIMIT' | 'DAILY_LIMIT'
    }

// 予約の判断だけを行う純粋関数。実予約は同一DBトランザクションで適用する必要がある。
export function evaluateInboundAdmission(input: unknown): AdmissionDecision {
  const parsed = admissionSchema.safeParse(input)
  if (!parsed.success) return { action: 'BLOCK', reason: 'INVALID_STATE' }
  const value = parsed.data
  if (value.state === 'PAUSED') return { action: 'BLOCK', reason: 'PAUSED' }
  if (value.state === 'LIMIT_REACHED' && value.reservedCount < value.limit) {
    return { action: 'BLOCK', reason: 'INVALID_STATE' }
  }
  if (
    value.dayChanged &&
    (value.state === 'LIMIT_REACHED' || value.reservedCount >= value.limit)
  ) {
    return { action: 'BLOCK', reason: 'PREVIOUS_DAY_LIMIT' }
  }
  if (value.alreadyReserved) return { action: 'EXISTING' }
  const count = value.dayChanged ? 0 : value.reservedCount
  if (count >= value.limit) return { action: 'BLOCK', reason: 'DAILY_LIMIT' }
  const nextCount = count + 1
  return {
    action: 'RESERVE',
    nextCount,
    nextState: nextCount === value.limit ? 'LIMIT_REACHED' : 'RUNNING',
  }
}

export function initialAdmissionSnapshot() {
  return {
    state: 'RUNNING' as const,
    reservedCount: 0,
    limit: DEFAULTS.dailyInboundLimit,
    dayChanged: false,
    alreadyReserved: false,
  }
}
