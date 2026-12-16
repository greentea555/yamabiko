import { z } from 'zod'
import { DEFAULTS, getJstDayKey } from '@yamabiko/domain'
import {
  FirestoreRestStore,
  InboundService,
  type HttpTransport,
} from '@yamabiko/firestore'
import { GmailReader } from './gmail'
import { VertexGemini } from './gemini'
import { SyncStore } from './sync-store'
import { executeWorker } from './worker'

const configSchema = z.object({
  WORKER_MODE: z.literal('ingest'),
  DRY_RUN: z.literal('true'),
  GCP_PROJECT_ID: z.string().regex(/^[a-z][a-z0-9-]{4,62}$/),
  ORGANIZATION_EMAIL: z.email(),
  GEMINI_ENABLED: z.enum(['true', 'false']).default('false'),
  GEMINI_MODEL_ID: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{0,127}$/)
    .default('gemini-3.1-flash-lite'),
  GEMINI_LOCATION: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,62}$/)
    .default('global'),
  GEMINI_MIN_CONFIDENCE: z.coerce
    .number()
    .min(0)
    .max(1)
    .default(DEFAULTS.minConfidence),
})
export function readRuntimeConfig(properties: Record<string, string>) {
  const config = configSchema.parse(properties)
  if (config.GCP_PROJECT_ID.startsWith('demo-'))
    throw new Error('REAL_PROJECT_REQUIRED')
  return config
}
export function createRuntime(properties: Record<string, string>) {
  const config = readRuntimeConfig(properties)
  const now = () => new Date()
  const token = () => ScriptApp.getOAuthToken()
  const transport: HttpTransport = {
    request: async (input) => {
      const response = UrlFetchApp.fetch(input.url, {
        method: input.method === 'POST' ? 'post' : 'get',
        headers: input.headers,
        ...(input.body === undefined
          ? {}
          : { payload: input.body, contentType: 'application/json' }),
        muteHttpExceptions: true,
        followRedirects: false,
      })
      const status = response.getResponseCode()
      // エラー本文はtokenやメールを含む可能性があるため解析・ログ出力しない。
      if (status < 200 || status >= 300) return { status, body: null }
      const text = response.getContentText()
      if (text.length > 2 * 1024 * 1024)
        throw new Error('API_RESPONSE_TOO_LARGE')
      return { status, body: text ? JSON.parse(text) : {} }
    },
  }
  const store = new FirestoreRestStore({
    projectId: config.GCP_PROJECT_ID,
    transport,
    accessToken: token,
  })
  const gmail = new GmailReader(transport, token, (data) =>
    Utilities.newBlob(Utilities.base64DecodeWebSafe(data)).getDataAsString(
      'UTF-8',
    ),
  )
  const gemini = new VertexGemini(config.GCP_PROJECT_ID, transport, token)
  const inbound = new InboundService(store, now)
  const sync = new SyncStore(store, now)
  return { config, store, gmail, gemini, inbound, sync, now, transport, token }
}

export async function runIngestion(properties: Record<string, string>) {
  const runtime = createRuntime(properties)
  // 停止中も再開依頼のみ最大5件読む。Gmail走査は開始しない。
  const response = await runtime.transport.request({
    url: `https://firestore.googleapis.com/v1/projects/${runtime.config.GCP_PROJECT_ID}/databases/(default)/documents:runQuery`,
    method: 'POST',
    headers: { Authorization: `Bearer ${runtime.token()}` },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'controlRequests' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'state' },
            op: 'EQUAL',
            value: { stringValue: 'REQUESTED' },
          },
        },
        limit: 5,
      },
    }),
  })
  if (response.status !== 200) throw new Error('CONTROL_REQUEST_READ_FAILED')
  const requests = z
    .array(z.object({ document: z.object({ name: z.string() }).optional() }))
    .parse(response.body)
  for (const entry of requests) {
    const requestId = entry.document?.name.split('/').at(-1)
    if (requestId) await runtime.inbound.applyResumeRequest(requestId)
  }
  return executeWorker({
    ...runtime,
    organizationEmail: runtime.config.ORGANIZATION_EMAIL,
    geminiEnabled: runtime.config.GEMINI_ENABLED === 'true',
    modelId: runtime.config.GEMINI_MODEL_ID,
    location: runtime.config.GEMINI_LOCATION,
    minConfidence: runtime.config.GEMINI_MIN_CONFIDENCE,
  })
}

// 初回だけ実行。既存文書を上書きしない。導入前の受信は取り込まない。
export async function initializeStorage(properties: Record<string, string>) {
  const runtime = createRuntime(properties)
  const adminEmail = z.email().parse(properties.INITIAL_ADMIN_EMAIL)
  const displayName = z
    .string()
    .trim()
    .min(1)
    .max(100)
    .parse(properties.INITIAL_ADMIN_NAME)
  const profile = await runtime.gmail.profile()
  if (
    profile.emailAddress.toLowerCase() !==
    runtime.config.ORGANIZATION_EMAIL.toLowerCase()
  )
    throw new Error('MAILBOX_MISMATCH')
  const now = runtime.now()
  const today = getJstDayKey(now)
  await runtime.store.run(async (tx) => {
    if (await tx.get('settings/automation'))
      throw new Error('ALREADY_INITIALIZED')
    const control = {
      state: 'RUNNING',
      dayKey: today,
      version: 1,
      pauseEventId: null,
      reason: null,
      autoReplySuppressedUntil: null,
      skipBefore: null,
    }
    tx.set(
      'settings/automation',
      {
        dailyInboundLimit: DEFAULTS.dailyInboundLimit,
        activationAt: now,
        autoReplyEnabled: false,
      },
      true,
    )
    tx.set('processingControl/inbound', control, true)
    tx.set(`dailyUsage/${today}`, { reservedCount: 0 }, true)
    tx.set(
      `discoveryUsage/${today}`,
      { pageAttempts: 0, candidateAttempts: 0, historyEvents: 0 },
      true,
    )
    tx.set(
      'workerState/sync',
      {
        historyId: profile.historyId,
        pageToken: null,
        pending: null,
        version: 1,
        budgetDay: today,
      },
      true,
    )
    tx.set(
      'systemStatus/inbound',
      {
        ...control,
        reservedCount: 0,
        dailyInboundLimit: DEFAULTS.dailyInboundLimit,
        updatedAt: now,
      },
      true,
    )
    tx.set(
      `access/${adminEmail}`,
      { active: true, role: 'ADMIN', boundUid: null, displayName, version: 1 },
      true,
    )
    tx.set('auditEvents/initialize', { action: 'INITIALIZE', at: now }, true)
  })
  return { state: 'INITIALIZED', dryRun: true }
}

export async function checkEnvironment(properties: Record<string, string>) {
  const runtime = createRuntime(properties)
  const profile = await runtime.gmail.profile()
  if (
    profile.emailAddress.toLowerCase() !==
    runtime.config.ORGANIZATION_EMAIL.toLowerCase()
  )
    throw new Error('MAILBOX_MISMATCH')
  const initialized = await runtime.store.run(
    async (tx) => (await tx.get('settings/automation')) !== null,
  )
  return {
    state: 'CONNECTED',
    mailboxMatches: true,
    initialized,
    dryRun: true,
    geminiEnabled: runtime.config.GEMINI_ENABLED === 'true',
    modelId: runtime.config.GEMINI_MODEL_ID,
    location: runtime.config.GEMINI_LOCATION,
  }
}
