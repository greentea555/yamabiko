import { afterEach, expect, it, vi } from 'vitest'
import { runWorker } from './index'

it('Google APIのグローバルが存在しない環境で外部副作用なく実行できる', async () => {
  expect(await runWorker()).toEqual({
    mode: 'mock',
    dryRun: true,
    ready: false,
    reason: 'MOCK_MODE',
    dailyInboundLimit: 30,
  })
})

afterEach(() => vi.unstubAllGlobals())
it('ScriptLockを取れなければ何も実行しない', async () => {
  vi.stubGlobal('PropertiesService', {
    getScriptProperties: () => ({ getProperty: () => 'ingest' }),
  })
  const release = vi.fn()
  vi.stubGlobal('LockService', {
    getScriptLock: () => ({ tryLock: () => false, releaseLock: release }),
  })
  expect(await runWorker()).toEqual({ state: 'BUSY' })
  expect(release).not.toHaveBeenCalled()
})
it('設定エラーでもロックを解放し、入力値をログに返さない', async () => {
  vi.stubGlobal('PropertiesService', {
    getScriptProperties: () => ({
      getProperty: () => 'ingest',
      getProperties: () => ({
        WORKER_MODE: 'ingest',
        DRY_RUN: 'invalid-private-value',
      }),
    }),
  })
  const release = vi.fn()
  vi.stubGlobal('LockService', {
    getScriptLock: () => ({ tryLock: () => true, releaseLock: release }),
  })
  expect(await runWorker()).toEqual({ state: 'ERROR', code: 'WORKER_FAILED' })
  expect(release).toHaveBeenCalledOnce()
})
