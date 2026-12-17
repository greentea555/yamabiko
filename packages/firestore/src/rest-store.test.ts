import { describe, expect, it } from 'vitest'
import { FirestoreRestStore } from './rest-store'

describe('Firestore RESTの障害境界', () => {
  it('実プロジェクトへEmulator設定を混ぜない', () => {
    expect(
      () =>
        new FirestoreRestStore({
          projectId: 'real-project',
          emulatorOrigin: 'http://127.0.0.1:8080',
          accessToken: () => 'owner',
          transport: { request: async () => ({ status: 200, body: {} }) },
        }),
    ).toThrow('INVALID_EMULATOR_TARGET')
  })
  it('コミット応答不明は予約操作を自動再実行しない', async () => {
    let commits = 0
    let operations = 0
    const store = new FirestoreRestStore({
      projectId: 'demo-yamabiko',
      accessToken: () => 'test-token',
      transport: {
        request: async ({ url }) => {
          if (url.endsWith(':beginTransaction'))
            return { status: 200, body: { transaction: 'tx' } }
          if (url.endsWith(':commit')) {
            commits++
            throw new Error('RESPONSE_LOST')
          }
          return { status: 200, body: {} }
        },
      },
    })
    await expect(
      store.run(async (tx) => {
        operations++
        tx.set('inboundReservations/a', { state: 'RESERVED' }, true)
      }),
    ).rejects.toThrow('RESPONSE_LOST')
    expect(commits).toBe(1)
    expect(operations).toBe(1)
  })
  it('競合の再試行は5回で終了', async () => {
    let commits = 0
    const store = new FirestoreRestStore({
      projectId: 'demo-yamabiko',
      accessToken: () => 'test-token',
      transport: {
        request: async ({ url }) => {
          if (url.endsWith(':beginTransaction'))
            return { status: 200, body: { transaction: 'tx' } }
          if (url.endsWith(':commit')) {
            commits++
            return { status: 409, body: {} }
          }
          return { status: 200, body: {} }
        },
      },
    })
    await expect(
      store.run(async (tx) => {
        tx.set('test/a', { count: 1 })
      }),
    ).rejects.toThrow('FIRESTORE_HTTP_409')
    expect(commits).toBe(5)
  })
})

it('競合の再試行はrollbackせず前transactionと待機を引き継ぐ', async () => {
  const begins: unknown[] = []
  const waits: number[] = []
  let commits = 0
  let rollbacks = 0
  const store = new FirestoreRestStore({
    projectId: 'demo-yamabiko',
    accessToken: () => 'test-token',
    waitBeforeRetry: async (attempt) => {
      waits.push(attempt)
    },
    transport: {
      request: async ({ url, body }) => {
        if (url.endsWith(':beginTransaction')) {
          begins.push(JSON.parse(body ?? '{}'))
          return { status: 200, body: { transaction: `tx${begins.length}` } }
        }
        if (url.endsWith(':commit'))
          return { status: ++commits === 1 ? 409 : 200, body: {} }
        if (url.endsWith(':rollback')) rollbacks++
        return { status: 200, body: {} }
      },
    },
  })
  await store.run(async (tx) => {
    tx.set('test/a', { count: 1 })
  })
  expect(begins[1]).toEqual({
    options: { readWrite: { retryTransaction: 'tx1' } },
  })
  expect(waits).toEqual([1])
  expect(rollbacks).toBe(0)
})
