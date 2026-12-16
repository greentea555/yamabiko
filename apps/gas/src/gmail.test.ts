import type { HttpTransport } from '@yamabiko/firestore'
import { expect, it, vi } from 'vitest'
import { GmailReader } from './gmail'
import { readRuntimeConfig } from './runtime'

it('Gmailの最小メタデータ取得では本文を要求しない', async () => {
  const request = vi.fn<HttpTransport['request']>(async () => ({
    status: 200,
    body: { id: 'a', threadId: 't', internalDate: '1000', labelIds: ['SPAM'] },
  }))
  const reader = new GmailReader(
    { request },
    () => 'test',
    () => '',
  )
  await reader.metadata('a')
  expect(request.mock.calls[0]?.[0]).toMatchObject({
    method: 'GET',
    url: expect.stringContaining('format=metadata'),
  })
})
it('HTML本文と添付は表示用本文へ混ぜない', async () => {
  const request = vi.fn<HttpTransport['request']>(async () => ({
    status: 200,
    body: {
      id: 'a',
      payload: {
        mimeType: 'multipart/mixed',
        parts: [
          { mimeType: 'text/html', body: { data: 'aGVsbG8' } },
          {
            mimeType: 'text/plain',
            filename: 'attachment.txt',
            body: { data: 'aGVsbG8' },
          },
        ],
      },
    },
  }))
  const reader = new GmailReader(
    { request },
    () => 'test',
    (value) => value,
  )
  expect(await reader.content('a')).toMatchObject({
    textBody: '',
    reviewReason: 'PLAIN_TEXT_UNAVAILABLE',
  })
})
it('巨大なhistoryページを処理し続けない', async () => {
  const reader = new GmailReader(
    {
      request: async () => ({
        status: 200,
        body: {
          historyId: '200',
          history: [
            {
              messagesAdded: Array.from({ length: 26 }, (_, i) => ({
                message: { id: `id${i}` },
              })),
            },
          ],
        },
      }),
    },
    () => 'test',
    () => '',
  )
  await expect(reader.history('100', null)).rejects.toThrow(
    'HISTORY_PAGE_TOO_LARGE',
  )
})
it('DRY_RUN未設定・無効値・demoプロジェクトでは実接続しない', () => {
  const config = {
    WORKER_MODE: 'ingest',
    DRY_RUN: 'true',
    GCP_PROJECT_ID: 'yamabiko-test',
    ORGANIZATION_EMAIL: 'club@example.com',
  }
  expect(readRuntimeConfig(config)).toMatchObject({
    ...config,
    GEMINI_ENABLED: 'false',
    GEMINI_MODEL_ID: 'gemini-3.1-flash-lite',
    GEMINI_LOCATION: 'global',
    GEMINI_MIN_CONFIDENCE: 0.9,
  })
  expect(() => readRuntimeConfig({ ...config, DRY_RUN: 'false' })).toThrow()
  expect(() =>
    readRuntimeConfig({ ...config, GCP_PROJECT_ID: 'demo-yamabiko' }),
  ).toThrow()
})
