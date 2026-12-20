import { z } from 'zod'
import type { HttpTransport, Transaction, TransactionStore } from './store'

type WireValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { arrayValue: { values: WireValue[] } }
  | { mapValue: { fields: Record<string, WireValue> } }

function encode(value: unknown): WireValue {
  if (value === null) return { nullValue: null }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value) && !Number.isSafeInteger(value))
      throw new Error('UNSAFE_NUMBER')
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value }
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } }
  if (typeof value === 'object' && value !== null)
    return { mapValue: { fields: fields(value) } }
  throw new Error('UNSUPPORTED_FIRESTORE_VALUE')
}

function fields(value: object): Record<string, WireValue> {
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, encode(entry)]),
  )
}

function decode(input: unknown): unknown {
  const value = z.record(z.string(), z.unknown()).parse(input)
  if ('stringValue' in value) return z.string().parse(value.stringValue)
  if ('booleanValue' in value) return z.boolean().parse(value.booleanValue)
  if ('nullValue' in value) return null
  if ('integerValue' in value)
    return z.coerce.number().int().safe().parse(value.integerValue)
  if ('doubleValue' in value) return z.number().parse(value.doubleValue)
  if ('timestampValue' in value)
    return z.coerce.date().parse(value.timestampValue)
  if ('arrayValue' in value) {
    return (
      z
        .object({ values: z.array(z.unknown()).optional() })
        .parse(value.arrayValue)
        .values?.map(decode) ?? []
    )
  }
  if ('mapValue' in value)
    return decodeFields(
      z
        .object({ fields: z.record(z.string(), z.unknown()).optional() })
        .parse(value.mapValue).fields ?? {},
    )
  throw new Error('UNSUPPORTED_FIRESTORE_RESPONSE')
}

function decodeFields(input: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(z.record(z.string(), z.unknown()).parse(input)).map(
      ([key, value]) => [key, decode(value)],
    ),
  )
}

class RestError extends Error {
  constructor(readonly status: number) {
    super(`FIRESTORE_HTTP_${status}`)
  }
}

// 通信とtoken取得を注入し、ブラウザのFirebase ID tokenとは別のIAM経路で使う。
export class FirestoreRestStore implements TransactionStore {
  private readonly root: string
  private readonly documentRoot: string

  constructor(
    private readonly options: {
      projectId: string
      transport: HttpTransport
      accessToken: () => string
      waitBeforeRetry?: (attempt: number) => Promise<void>
      emulatorOrigin?: string
    },
  ) {
    if (!/^[a-z][a-z0-9-]{4,62}$/.test(options.projectId))
      throw new Error('INVALID_PROJECT_ID')
    if (
      options.emulatorOrigin &&
      (!options.projectId.startsWith('demo-') ||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(options.emulatorOrigin))
    ) {
      throw new Error('INVALID_EMULATOR_TARGET')
    }
    this.documentRoot = `projects/${options.projectId}/databases/(default)/documents`
    this.root = `${options.emulatorOrigin ?? 'https://firestore.googleapis.com'}/v1/${this.documentRoot}`
  }

  private path(path: string): string {
    const segments = path.split('/')
    if (
      segments.length % 2 !== 0 ||
      segments.some((part) => !part || part === '.' || part === '..')
    )
      throw new Error('INVALID_DOCUMENT_PATH')
    return segments.map(encodeURIComponent).join('/')
  }

  private async request(
    method: 'GET' | 'POST',
    suffix: string,
    body?: unknown,
  ) {
    const token = this.options.accessToken()
    if (!token) throw new Error('MISSING_ACCESS_TOKEN')
    const response = await this.options.transport.request({
      url: this.root + suffix,
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (response.status < 200 || response.status >= 300)
      throw new RestError(response.status)
    return response.body
  }

  async run<T>(
    operation: (transaction: Transaction) => Promise<T>,
  ): Promise<T> {
    let retryTransaction: string | undefined
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { transaction } = z
        .object({ transaction: z.string().min(1) })
        .parse(
          await this.request('POST', ':beginTransaction', {
            options: {
              readWrite: retryTransaction ? { retryTransaction } : {},
            },
          }),
        )
      const writes: object[] = []
      try {
        const result = await operation({
          get: async (path) => {
            if (writes.length) throw new Error('READ_AFTER_WRITE')
            this.path(path)
            // batchGetのJSON本文にtransactionを渡す。GETのbytesクエリはEmulator非対応。
            const entries = z
              .array(
                z.object({
                  found: z
                    .object({
                      fields: z.record(z.string(), z.unknown()).optional(),
                    })
                    .optional(),
                  missing: z.string().optional(),
                }),
              )
              .parse(
                await this.request('POST', ':batchGet', {
                  documents: [`${this.documentRoot}/${path}`],
                  transaction,
                }),
              )
            const entry = entries[0]
            if (entries.length !== 1 || !entry)
              throw new Error('INVALID_BATCH_RESPONSE')
            if (entry.found) return decodeFields(entry.found.fields ?? {})
            if (entry.missing === `${this.documentRoot}/${path}`) return null
            throw new Error('INVALID_BATCH_RESPONSE')
          },
          set: (path, data, createOnly = false) => {
            this.path(path)
            writes.push({
              update: {
                name: `${this.documentRoot}/${path}`,
                fields: fields(data),
              },
              ...(createOnly ? { currentDocument: { exists: false } } : {}),
            })
          },
        })
        await this.request('POST', ':commit', { transaction, writes })
        return result
      } catch (error) {
        if (error instanceof RestError && error.status === 409 && attempt < 4) {
          // ABORTEDはrollbackせず前のtransactionを渡し、競合時の優先順位を維持する。
          retryTransaction = transaction
          await this.options.waitBeforeRetry?.(attempt + 1)
          continue
        }
        try {
          await this.request('POST', ':rollback', { transaction })
        } catch {
          /* 期限切れtransactionは再利用しない。 */
        }
        throw error
      }
    }
    throw new Error('TRANSACTION_RETRY_EXHAUSTED')
  }
}
