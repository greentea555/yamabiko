import { z } from 'zod'
import {
  DEFAULTS,
  getJstDayKey,
  autoReplyTemplateSchema,
} from '@yamabiko/domain'
import {
  FirestoreRestStore,
  InboundService,
  type HttpTransport,
} from '@yamabiko/firestore'
import { GmailReader } from './gmail'
import { VertexGemini } from './gemini'
import { SyncStore } from './sync-store'
import { executeWorker } from './worker'
import { ReplyGmail } from './reply-gmail'
import { AutoReplyStore } from './auto-reply-store'
import { executeAutoReply } from './auto-reply-worker'

const configSchema = z.object({
  WORKER_MODE: z.literal('ingest'),
  DRY_RUN: z.enum(['true', 'false']),
  MAIL_SEND_ENABLED: z.enum(['true', 'false']).default('false'),
  AUTO_REPLY_ENABLED: z.enum(['true', 'false']).default('false'),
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
  if (config.DRY_RUN === 'false' && config.MAIL_SEND_ENABLED !== 'true')
    throw new Error('LIVE_SEND_NOT_ENABLED')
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
    waitBeforeRetry: async (attempt) => {
      Utilities.sleep(
        Math.min(1600, 100 * 2 ** attempt) + Math.floor(Math.random() * 100),
      )
    },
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
  const startedAt = runtime.now().getTime()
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
  const templateRaw = await runtime.store.run(async (tx) =>
    tx.get('settings/autoReply'),
  )
  const template = autoReplyTemplateSchema.safeParse(templateRaw)
  const result = await executeWorker({
    ...runtime,
    autoReplyTemplate:
      runtime.config.AUTO_REPLY_ENABLED === 'true' &&
      template.success &&
      template.data.enabled &&
      template.data.approved
        ? template.data
        : null,
    organizationEmail: runtime.config.ORGANIZATION_EMAIL,
    geminiEnabled: runtime.config.GEMINI_ENABLED === 'true',
    modelId: runtime.config.GEMINI_MODEL_ID,
    location: runtime.config.GEMINI_LOCATION,
    minConfidence: runtime.config.GEMINI_MIN_CONFIDENCE,
  })
  if (runtime.now().getTime() - startedAt >= 270000) return result
  const profile = await runtime.gmail.profile()
  if (
    profile.emailAddress.toLowerCase() !==
    runtime.config.ORGANIZATION_EMAIL.toLowerCase()
  )
    throw new Error('MAILBOX_MISMATCH')
  const replyStore = new AutoReplyStore(runtime.store, runtime.now)
  const replyGmail = new ReplyGmail(runtime.transport, runtime.token, (text) =>
    Utilities.base64Encode(text, Utilities.Charset.UTF_8),
  )
  // 復旧と新規処理は別々に最大5件。巨大キューの全走査は行わない。
  for (const field of ['recoveryPending', 'state']) {
    const response = await runtime.transport.request({
      url: `https://firestore.googleapis.com/v1/projects/${runtime.config.GCP_PROJECT_ID}/databases/(default)/documents:runQuery`,
      method: 'POST',
      headers: { Authorization: `Bearer ${runtime.token()}` },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'outbox' }],
          where: {
            fieldFilter: {
              field: { fieldPath: field },
              op: 'EQUAL',
              value:
                field === 'state'
                  ? { stringValue: 'QUEUED' }
                  : { booleanValue: true },
            },
          },
          limit: 5,
        },
      }),
    })
    if (response.status !== 200) throw new Error('OUTBOX_READ_FAILED')
    const jobs = z
      .array(z.object({ document: z.object({ name: z.string() }).optional() }))
      .parse(response.body)
    for (const item of jobs) {
      if (runtime.now().getTime() - startedAt >= 270000) return result
      const id = item.document?.name.split('/').at(-1)
      if (id)
        await executeAutoReply({
          id,
          store: replyStore,
          gmail: replyGmail,
          organization: runtime.config.ORGANIZATION_EMAIL.toLowerCase(),
          dryRun: runtime.config.DRY_RUN === 'true',
          enabled: runtime.config.AUTO_REPLY_ENABLED === 'true',
        })
    }
  }
  return result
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
    tx.set('workerState/outboundBudget', { dayKey: today }, true)
    tx.set(`dailyOutboundUsage/${today}`, { recipients: 0 }, true)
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
  return { state: 'INITIALIZED', dryRun: runtime.config.DRY_RUN === 'true' }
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
    dryRun: runtime.config.DRY_RUN === 'true',
    geminiEnabled: runtime.config.GEMINI_ENABLED === 'true',
    modelId: runtime.config.GEMINI_MODEL_ID,
    location: runtime.config.GEMINI_LOCATION,
  }
}

// 既存環境の送信予算を初回だけ作成。通常運用で再初期化・枠のリセットをしない。
export async function initializeReplyStorage(
  properties: Record<string, string>,
) {
  const runtime = createRuntime(properties)
  if (runtime.config.DRY_RUN !== 'true') throw new Error('DRY_RUN_REQUIRED')
  const profile = await runtime.gmail.profile()
  if (
    profile.emailAddress.toLowerCase() !==
    runtime.config.ORGANIZATION_EMAIL.toLowerCase()
  )
    throw new Error('MAILBOX_MISMATCH')
  await runtime.store.run(async (tx) => {
    if (!(await tx.get('settings/automation')))
      throw new Error('NOT_INITIALIZED')
    const existing = await tx.get('workerState/outboundBudget')
    const today = getJstDayKey(runtime.now())
    const usage = await tx.get(`dailyOutboundUsage/${today}`)
    if (existing || usage) throw new Error('ALREADY_INITIALIZED')
    tx.set('workerState/outboundBudget', { dayKey: today }, true)
    tx.set(`dailyOutboundUsage/${today}`, { recipients: 0 }, true)
    tx.set(
      'auditEvents/initialize-replies',
      { action: 'INITIALIZE_REPLY_BUDGET', at: runtime.now() },
      true,
    )
  })
  return { state: 'REPLY_BUDGET_INITIALIZED', dryRun: true }
}
