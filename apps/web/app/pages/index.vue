<script setup lang="ts">
import { computed, ref } from 'vue'
import { CATEGORY_LABELS, DEFAULTS, categorySchema } from '@yamabiko/domain'
import { demoInquiries } from '@yamabiko/test-fixtures'

defineOptions({ name: 'InquiryDemoPage' })

const keyword = ref('')
const category = ref('ALL')
const onlyReview = ref(false)
const selectedId = ref<string | null>(null)
const inquiries = computed(() => {
  const query = keyword.value.trim().toLocaleLowerCase('ja')
  return demoInquiries.filter(
    (item) =>
      (category.value === 'ALL' || category.value === item.category) &&
      (!onlyReview.value || item.needsReview) &&
      [item.senderName, item.email, item.subject, item.summary].some((value) =>
        value.toLocaleLowerCase('ja').includes(query),
      ),
  )
})
const selected = computed(() =>
  demoInquiries.find((item) => item.id === selectedId.value),
)
const reviewCount = demoInquiries.filter((item) => item.needsReview).length
const dateFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: DEFAULTS.timezone,
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

function resetFilters() {
  keyword.value = ''
  category.value = 'ALL'
  onlyReview.value = false
}
</script>

<template>
  <div class="app-shell">
    <header class="site-header">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">山</span>
        <div><strong>yamabiko</strong><span>お問い合わせ管理</span></div>
      </div>
      <UBadge color="neutral" variant="subtle" size="lg">デモ環境</UBadge>
    </header>
    <main id="main-content" class="main-content">
      <div class="demo-banner" role="note">
        <strong>サンプルデータで操作を確認できます</strong>
        <p>
          Googleへの接続・ログイン・メール送信は行いません。表示される人物とメールはすべて架空です。
        </p>
      </div>
      <div class="page-heading">
        <div>
          <p class="eyebrow">INQUIRIES</p>
          <h1>お問い合わせ</h1>
          <p>届いた内容を確認して、次の対応へ。</p>
        </div>
        <span class="muted">サンプル日付：2026年12月13日</span>
      </div>
      <section class="metrics" aria-label="サンプルの受付状況">
        <article class="metric">
          <span>表示対象</span
          ><strong>{{ demoInquiries.length }}<small>件</small></strong>
          <p>架空の問い合わせ</p>
        </article>
        <article class="metric">
          <span>確認待ち</span
          ><strong>{{ reviewCount }}<small>件</small></strong>
          <p>担当者による確認が必要</p>
        </article>
        <article class="metric">
          <span>1日の受信上限</span
          ><strong>{{ DEFAULTS.dailyInboundLimit }}<small>通</small></strong>
          <p>設定の初期値</p>
        </article>
      </section>
      <section class="inbox" aria-labelledby="inbox-title">
        <div class="section-heading">
          <h2 id="inbox-title">問い合わせ一覧</h2>
          <span class="muted" aria-live="polite"
            >{{ inquiries.length }}件表示</span
          >
        </div>
        <div class="filters">
          <label class="search-field"
            >キーワード<UInput
              v-model="keyword"
              placeholder="氏名・件名・要約など"
              size="xl"
              class="w-full"
          /></label>
          <label
            >カテゴリ<select v-model="category">
              <option value="ALL">すべて</option>
              <option
                v-for="value in categorySchema.options"
                :key="value"
                :value="value"
              >
                {{ CATEGORY_LABELS[value] }}
              </option>
            </select></label
          >
          <label class="checkbox-field"
            ><input v-model="onlyReview" type="checkbox" />確認待ちのみ</label
          >
        </div>
        <ul v-if="inquiries.length" class="inquiry-list">
          <li v-for="item in inquiries" :key="item.id" class="inquiry-card">
            <div class="card-content">
              <div class="card-meta">
                <UBadge color="neutral" variant="subtle">{{
                  CATEGORY_LABELS[item.category]
                }}</UBadge><UBadge
                  v-if="item.needsReview"
                  color="warning"
                  variant="subtle"
                  >確認待ち</UBadge
                ><span v-else class="muted">未対応</span
                ><time :datetime="item.receivedAt">{{
                  dateFormatter.format(new Date(item.receivedAt))
                }}</time>
              </div>
              <h3>{{ item.subject }}</h3>
              <p>{{ item.summary }}</p>
              <span class="sender"
                >{{ item.senderName }} · {{ item.email }}</span
              >
            </div>
            <UButton
              color="neutral"
              variant="outline"
              size="xl"
              :aria-label="`${item.subject}の詳細を見る`"
              @click="selectedId = item.id"
              >詳細を見る</UButton
            >
          </li>
        </ul>
        <div v-else class="empty-state">
          <h3>条件に合う問い合わせがありません</h3>
          <p>キーワードやカテゴリを変更してください。</p>
          <UButton
            color="neutral"
            variant="outline"
            size="xl"
            @click="resetFilters"
            >絞り込みを解除</UButton
          >
        </div>
      </section>
      <UModal
        :open="Boolean(selected)"
        :title="selected?.subject ?? '問い合わせ詳細'"
        description="サンプルメールの内容です。返信機能は未接続です。"
        @update:open="
          (open) => {
            if (!open) selectedId = null
          }
        "
      >
        <template #body>
          <div v-if="selected" class="detail-content">
            <p>
              <strong>{{ selected.senderName }}</strong><br />{{
                selected.email
              }}
            </p>
            <p v-if="selected.reviewReason" class="review-notice">
              {{ selected.reviewReason }}
            </p>
            <h3>受信本文</h3>
            <p class="mail-body">{{ selected.body }}</p>
            <p class="muted">この段階では返信・保存はできません。</p>
          </div>
        </template>
        <template #footer
          ><UButton
            color="neutral"
            variant="outline"
            size="xl"
            @click="selectedId = null"
            >閉じる</UButton
          ></template
        >
      </UModal>
      <footer class="page-footer">
        yamabiko · モック環境 / 実メール送信なし
      </footer>
    </main>
  </div>
</template>
