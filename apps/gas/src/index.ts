import { DEFAULTS } from '@yamabiko/domain'
import {
  checkEnvironment as check,
  initializeStorage as initialize,
  runIngestion,
  initializeReplyStorage as initializeReplies,
} from './runtime'

async function locked(
  operation: (properties: Record<string, string>) => Promise<unknown>,
) {
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(1000)) return { state: 'BUSY' }
  try {
    return await operation(
      PropertiesService.getScriptProperties().getProperties(),
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const safe =
      /^(MAILBOX_MISMATCH|LIVE_SEND_NOT_ENABLED|DRY_RUN_REQUIRED|NOT_INITIALIZED|OUTBOX_READ_FAILED|OUTBOUND_BUDGET_MISSING|ALREADY_INITIALIZED|REAL_PROJECT_REQUIRED|CONTROL_REQUEST_READ_FAILED|API_RESPONSE_TOO_LARGE|FIRESTORE_HTTP_\d{3}|GMAIL_HTTP_\d{3}|GMAIL_NOT_FOUND)$/.test(
        message,
      )
    return { state: 'ERROR', code: safe ? message : 'WORKER_FAILED' }
  } finally {
    lock.releaseLock()
  }
}

export async function runWorker() {
  if (
    typeof PropertiesService === 'undefined' ||
    (PropertiesService.getScriptProperties().getProperty('WORKER_MODE') ??
      'mock') === 'mock'
  ) {
    return {
      mode: 'mock' as const,
      dryRun: DEFAULTS.dryRun,
      ready: false,
      reason: 'MOCK_MODE' as const,
      dailyInboundLimit: DEFAULTS.dailyInboundLimit,
    }
  }
  return locked(runIngestion)
}
export async function checkEnvironment() {
  return locked(check)
}
export async function initializeStorage() {
  return locked(initialize)
}

export async function initializeReplyStorage() {
  return locked(initializeReplies)
}
