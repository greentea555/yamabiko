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
      version: 1,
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
    await page
      .getByText('自動返信テンプレート・毎月の例会日程（管理者）', {
        exact: true,
      })
      .click()
    await expect(page.getByText('設定を読み込みました。')).toBeVisible()
    const jstNow = new Date(Date.now() + 9 * 3600000)
    const jstTomorrow = new Date(jstNow.getTime() + 24 * 3600000)
    await page
      .getByLabel('適用月（JST）')
      .fill(jstNow.toISOString().slice(0, 7))
    await page
      .getByLabel('例会開始日時（JST）')
      .fill(jstTomorrow.toISOString().slice(0, 10) + 'T19:00')
    await page
      .getByRole('button', { name: '差し込みを確認', exact: true })
      .click()
    await expect(
      page.getByText('差し込み結果（見本）', { exact: true }),
    ).toBeVisible()
    await page.getByLabel('文面・判定条件・例会日程を確認して承認する').check()
    await page.getByLabel('このテンプレートの自動返信を有効にする').check()
    await page
      .getByRole('button', { name: 'テンプレート設定を保存', exact: true })
      .click()
    await expect(
      page.getByText('設定を保存しました。実送信にはGAS側の有効化も必要です。'),
    ).toBeVisible()
    await page.screenshot({
      path: 'test-results/auto-reply-settings-desktop.png',
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 390, height: 844 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: 'test-results/auto-reply-settings-mobile.png',
      fullPage: true,
      animations: 'disabled',
    })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page
      .getByLabel('判定プロンプト（固定条件への補足）')
      .fill('個別相談があれば確認待ちにしてください。')
    await expect(
      page.getByLabel('文面・判定条件・例会日程を確認して承認する'),
    ).not.toBeChecked()
    await expect(
      page.getByLabel('このテンプレートの自動返信を有効にする'),
    ).not.toBeChecked()
    await page
      .getByRole('button', { name: 'テンプレート設定を保存', exact: true })
      .click()
    await expect(
      page.getByText('設定を保存しました。実送信にはGAS側の有効化も必要です。'),
    ).toBeVisible()
    await env.withSecurityRulesDisabled(async (context) => {
      const saved = await getDoc(doc(context.firestore(), 'settings/autoReply'))
      expect(saved.data()).toMatchObject({
        version: 2,
        approved: false,
        enabled: false,
      })
    })
    await page
      .getByText('自動返信テンプレート・毎月の例会日程（管理者）', {
        exact: true,
      })
      .click()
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
    await page
      .getByLabel('返信本文', { exact: true })
      .fill('架空の返信文案です。\n<script>外部コードは実行しません</script>')
    await page
      .getByRole('button', { name: '下書きを保存', exact: true })
      .click()
    await expect(
      page.getByText('下書きを保存しました。メールは送信していません。'),
    ).toBeVisible()
    await page.getByRole('button', { name: '本文をプレビュー' }).click()
    await expect(
      page.getByRole('region', { name: '返信本文のプレビュー' }),
    ).toContainText('<script>外部コードは実行しません</script>')
    await page.screenshot({
      path: 'test-results/workspace-reply-desktop.png',
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.screenshot({
      path: 'test-results/workspace-desktop.png',
      fullPage: true,
      animations: 'disabled',
    })
    await page.getByRole('button', { name: /架空の問い合わせ/ }).click()
    await expect(page.getByLabel('返信本文', { exact: true })).toHaveValue(
      /架空の返信文案です/,
    )
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'inquiries/one'), { version: 2 })
    })
    await expect(
      page.getByRole('button', { name: '下書きを保存', exact: true }),
    ).toBeDisabled()
    await page
      .getByRole('button', { name: '最新のやり取りを確認しました' })
      .click()
    await page
      .getByLabel('返信本文', { exact: true })
      .fill('新しい履歴を確認した返信')
    await page.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(
      page.getByText('未保存の変更を破棄して閉じますか？'),
    ).toBeVisible()
    await page.getByRole('button', { name: '編集を続ける' }).click()
    await page
      .getByRole('button', { name: '下書きを保存', exact: true })
      .click()
    await expect(
      page.getByText('下書きを保存しました。メールは送信していません。'),
    ).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: '本文をプレビュー' }).click()
    await page.screenshot({
      path: 'test-results/workspace-reply-mobile.png',
      fullPage: true,
      animations: 'disabled',
    })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
    await page.getByRole('button', { name: '閉じる', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.screenshot({
      path: 'test-results/workspace-mobile.png',
      fullPage: true,
      animations: 'disabled',
    })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByText('受信再開の手続き').click()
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
      const draft = await getDoc(
        doc(db, `drafts/${grant.data()?.boundUid}_one`),
      )
      expect(draft.data()).toMatchObject({
        body: '新しい履歴を確認した返信',
        baseVersion: 2,
        revision: 2,
      })
      expect((await getDocs(collection(db, 'outbox'))).size).toBe(0)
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
