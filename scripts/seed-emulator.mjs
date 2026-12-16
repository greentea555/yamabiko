import { initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'

// 固定のローカルdemoプロジェクトだけを初期化する。実データは使わない。
if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080')
  throw new Error('LOCAL_EMULATOR_REQUIRED')
const env = await initializeTestEnvironment({
  projectId: 'demo-yamabiko',
  firestore: { host: '127.0.0.1', port: 8080 },
})
const now = new Date()
const dayKey = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10)
try {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    const control = {
      state: 'RUNNING',
      dayKey,
      version: 1,
      pauseEventId: null,
      reason: null,
      autoReplySuppressedUntil: null,
      skipBefore: null,
    }
    for (const [path, data] of Object.entries({
      'settings/automation': { dailyInboundLimit: 30, activationAt: now },
      'processingControl/inbound': control,
      [`dailyUsage/${dayKey}`]: { reservedCount: 0 },
      'systemStatus/inbound': {
        ...control,
        reservedCount: 0,
        dailyInboundLimit: 30,
        updatedAt: now,
      },
      'access/admin@example.com': {
        active: true,
        boundUid: null,
        role: 'ADMIN',
        displayName: '架空の管理者',
        version: 1,
      },
      'inquiries/demo': {
        subject: '架空の問い合わせ（ローカル表示確認）',
        version: 1,
      },
    }))
      await setDoc(doc(db, path), data)
  })
  console.log(
    'ローカルdemoデータを初期化しました。admin@example.comでログインできます。',
  )
} finally {
  await env.cleanup()
}
