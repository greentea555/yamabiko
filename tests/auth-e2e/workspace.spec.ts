import { test, expect } from '@playwright/test'
import { initializeTestEnvironment } from '@firebase/rules-unit-testing'
import {
  doc,
  setDoc,
  updateDoc,
  getDoc,
  getDocs,
  collection,
} from 'firebase/firestore'

test('Googleログイン・UID初回紐付け・再開依頼・権限失効', async ({ page }) => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080')
    throw new Error('LOCAL_EMULATOR_REQUIRED')
  const env = await initializeTestEnvironment({
    projectId: 'demo-yamabiko',
    firestore: { host: '127.0.0.1', port: 8080 },
  })
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    await setDoc(doc(db, 'access/browser@example.com'), {
      active: true,
      boundUid: null,
      role: 'ADMIN',
      displayName: '架空の管理者',
      version: 1,
    })
    await setDoc(doc(db, 'inquiries/one'), {
      subject: '架空の問い合わせ',
      senderName: '架空の送信者',
      senderEmail: 'sender@example.com',
      category: 'QUESTION',
      status: 'NEW',
      summary: '架空の要約',
      firstReceivedAt: new Date('2026-12-01T01:00:00Z'),
    })
    await setDoc(doc(db, 'messages/received'), {
      inquiryId: 'one',
      direction: 'INBOUND',
      subject: '問い合わせの件名',
      textBody: '最初の架空本文',
      internalDate: new Date('2026-12-01T01:00:00Z'),
      aiResult: {
        category: 'JOIN',
        confidence: 0.96,
        summary: '登山初心者で入会を希望している',
        senderName: null,
        requiresHumanReview: false,
        reason: '本文に入会希望が明記されています',
      },
      aiUsage: { promptTokens: 120, outputTokens: 40 },
      reviewReason: null,
      reviewReasons: [],
    })
    await setDoc(doc(db, 'messages/sent'), {
      inquiryId: 'one',
      direction: 'OUTBOUND',
      subject: '問い合わせの件名',
      textBody: '返信の架空本文',
      internalDate: new Date('2026-12-01T02:00:00Z'),
    })
    const status = {
      state: 'PAUSED',
      reservedCount: 30,
      dailyInboundLimit: 30,
      pauseEventId: 'pause1',
      version: 2,
    }
    await setDoc(doc(db, 'processingControl/inbound'), status)
    await setDoc(doc(db, 'systemStatus/inbound'), status)
  })
  try {
    await page.goto('/workspace')
    const popupPromise = page.waitForEvent('popup')
    await page.getByRole('button', { name: 'Googleでログイン' }).click()
    const popup = await popupPromise
    await popup.getByRole('button', { name: 'Add new account' }).click()
    await popup.locator('#email-input').fill('browser@example.com')
    await popup.locator('#display-name-input').fill('架空の管理者')
    await popup.locator('#sign-in').click()
    await expect(page.getByText('ログイン済み（ADMIN）')).toBeVisible()
    await expect(
      page.getByText('架空の問い合わせ', { exact: true }),
    ).toBeVisible()
    await page.getByRole('button', { name: /架空の問い合わせ/ }).click()
    await expect(
      page.getByRole('heading', { name: 'メールのやり取り' }),
    ).toBeVisible()
    await expect(page.getByText('最初の架空本文')).toBeVisible()
    await expect(page.getByText('返信の架空本文')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'AI分類' })).toBeVisible()
    await expect(page.getByText('分類：JOIN')).toBeVisible()
    await expect(page.getByText('確信度：96%')).toBeVisible()
    const messages = page.locator('ol > li')
    await expect(messages).toHaveCount(2)
    await expect(messages.nth(0).locator('strong')).toHaveText('受信')
    await expect(messages.nth(1).locator('strong')).toHaveText('送信')
    await page.getByLabel('再開理由').fill('ローカル試験で確認済み')
    await page.getByRole('button', { name: '再開を依頼' }).click()
    await expect(page.getByRole('alert')).toContainText('適用待ち')
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      const requests = await getDocs(collection(db, 'controlRequests'))
      expect(requests.size).toBe(1)
      expect(requests.docs[0]?.data().state).toBe('REQUESTED')
      const grant = await getDoc(doc(db, 'access/browser@example.com'))
      expect(grant.data()?.boundUid).toBeTruthy()
      await updateDoc(doc(db, 'access/browser@example.com'), { active: false })
    })
    await expect(
      page.getByText('架空の問い合わせ', { exact: true }),
    ).toHaveCount(0)
    await expect(page.getByRole('button', { name: '再開を依頼' })).toHaveCount(
      0,
    )
    await page.getByRole('button', { name: 'ログアウト' }).click()
    await expect(
      page.getByRole('button', { name: 'Googleでログイン' }),
    ).toBeVisible()
  } finally {
    await env.cleanup()
  }
})
