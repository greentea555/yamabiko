import { afterEach, expect, it, vi } from 'vitest'
import { runWorker } from './index'
import { readRuntimeConfig } from './runtime'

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
it('Geminiは既定で無効、許可されたモデル設定だけを受け付ける', () => {
  const config = readRuntimeConfig({
    WORKER_MODE: 'ingest',
    DRY_RUN: 'true',
    GCP_PROJECT_ID: 'yamabiko-test',
    ORGANIZATION_EMAIL: 'club@example.com',
  })
  expect(config).toMatchObject({
    GEMINI_ENABLED: 'false',
    GEMINI_MODEL_ID: 'gemini-3.1-flash-lite',
    GEMINI_LOCATION: 'global',
    GEMINI_MIN_CONFIDENCE: 0.9,
  })
  expect(() =>
    readRuntimeConfig({
      WORKER_MODE: 'ingest',
      DRY_RUN: 'true',
      GCP_PROJECT_ID: 'yamabiko-test',
      ORGANIZATION_EMAIL: 'club@example.com',
      GEMINI_MODEL_ID: 'https://attacker.example/model',
    }),
  ).toThrow()
})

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

it('実送信はDRY_RUN解除とMAIL_SEND_ENABLEDの両方を要求する', () => {
  const properties = {
    WORKER_MODE: 'ingest',
    DRY_RUN: 'false',
    GCP_PROJECT_ID: 'yamabiko-test',
    ORGANIZATION_EMAIL: 'club@example.com',
  }
  expect(() => readRuntimeConfig(properties)).toThrow('LIVE_SEND_NOT_ENABLED')
  expect(
    readRuntimeConfig({ ...properties, MAIL_SEND_ENABLED: 'true' }),
  ).toMatchObject({ DRY_RUN: 'false', AUTO_REPLY_ENABLED: 'false' })
})
