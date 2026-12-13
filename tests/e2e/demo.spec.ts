import { expect, test } from '@playwright/test'

test('検索、確認待ちフィルタ、詳細表示をモックで操作できる', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'お問い合わせ', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('Googleへの接続・ログイン・メール送信は行いません。', {
      exact: false,
    }),
  ).toBeVisible()
  await page.getByLabel('確認待ちのみ').check()
  await expect(page.getByText('2件表示')).toBeVisible()
  await page.getByLabel('キーワード').fill('体験')
  await expect(page.getByText('1件表示')).toBeVisible()
  await page.getByRole('button', { name: '体験参加の相談の詳細を見る' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '受信本文' })).toBeVisible()
  await expect(
    dialog.getByText('この段階では返信・保存はできません。'),
  ).toBeVisible()
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click()
  await expect(dialog).not.toBeVisible()
})

test('該当なしから絞り込みを解除でき、横にはみ出さない', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('キーワード').fill('該当しないキーワード')
  await expect(page.getByText('条件に合う問い合わせがありません')).toBeVisible()
  await page.getByRole('button', { name: '絞り込みを解除' }).click()
  await expect(page.getByText('3件表示')).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
})
