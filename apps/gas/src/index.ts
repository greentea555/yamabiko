import { DEFAULTS } from '@yamabiko/domain'

// 本番アダプター実装前はGmail/Firestore/Geminiを一切呼ばない。
export function runWorker() {
  return {
    mode: 'mock' as const,
    dryRun: DEFAULTS.dryRun,
    ready: false,
    reason: 'PRODUCTION_ADAPTERS_NOT_IMPLEMENTED' as const,
    dailyInboundLimit: DEFAULTS.dailyInboundLimit,
  }
}
