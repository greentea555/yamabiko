<script setup lang="ts">
import { CATEGORY_LABELS, categorySchema } from '@yamabiko/domain'
defineOptions({ name: 'WorkspacePage' })
const {
  state,
  role,
  loggedIn,
  busy,
  error,
  status,
  inquiries,
  selectedInquiryId,
  messages,
  enabled,
  login,
  logout,
  resume,
  selectInquiry,
  loadDraft,
  saveDraft,
  loadAutoReplyTemplate,
  saveAutoReplyTemplate,
} = useWorkspace()
const keyword = ref('')
const category = ref('ALL')
const onlyReview = ref(false)
const editor = useTemplateRef('editor')
const discardPrompt = ref(false)
const selected = computed(() =>
  inquiries.value.find((item) => item.id === selectedInquiryId.value),
)
const filtered = computed(() =>
  inquiries.value.filter(
    (item) =>
      (category.value === 'ALL' || item.category === category.value) &&
      (!onlyReview.value || item.needsReview) &&
      [item.subject, item.senderName, item.senderEmail, item.summary].some(
        (value) =>
          value
            .toLocaleLowerCase('ja')
            .includes(keyword.value.trim().toLocaleLowerCase('ja')),
      ),
  ),
)
const reviewCount = computed(
  () => inquiries.value.filter((item) => item.needsReview).length,
)
function categoryLabel(value: string) {
  const parsed = categorySchema.safeParse(value)
  return parsed.success ? CATEGORY_LABELS[parsed.data] : value
}
function resetFilters() {
  keyword.value = ''
  category.value = 'ALL'
  onlyReview.value = false
}
function discardAndClose() {
  discardPrompt.value = false
  selectInquiry(null)
}
function closeDetail() {
  if (editor.value?.dirty) {
    discardPrompt.value = true
    return
  }
  selectInquiry(null)
}
const replyStateLabels: Record<string, string> = {
  NOT_REQUESTED: '未予約',
  QUEUED: '送信待ち',
  HELD: '確認待ち（送信保留）',
  SENDING: '送信処理中',
  UNKNOWN: '送信結果不明（再送禁止・送信済み照合待ち）',
  DRY_RUN: '送信テスト完了（実送信なし）',
  SENT: '送信済み',
}
const reason = ref('')
const resumeMode = ref<'BACKLOG' | 'SKIP'>('BACKLOG')
const reviewReasonLabels: Record<string, string> = {
  THREAD_CHANGED: '新しいやり取りがあるため、原本を確認してください',
  UNSAFE_RECIPIENT: '返信先の一致を確認できません',
  SENDER_AUTH_UNVERIFIED: '送信者の認証を確認できません',
  AUTOMATED_SENDER: '自動通知・配信リストの可能性があります',
  SENDER_COOLDOWN: '同じ送信者への案内から24時間以内です',
  INBOUND_PAUSED: '受信停止中のため自動返信も保留しています',
  OUTBOUND_LIMIT: '本日の送信上限に達しました',
  TEMPLATE_CHANGED: 'テンプレートが更新されたため確認が必要です',
  MEETING_EXPIRED: '例会日時または適用月の更新が必要です',
  TEMPLATE_NOT_APPROVED: 'テンプレートが未承認または無効です',
  AUTO_REPLY_DISABLED: '自動返信が無効です',
  AUTO_REPLY_CHECK_FAILED:
    '送信前確認に失敗しました。管理者が設定・原本を確認してください',
  AUTO_REPLY_REVIEW: '年齢・登山経験・希望内容・氏名の確認が必要です',
  AUTO_REPLY_HELD: '自動返信の条件・テンプレート・例会日程を確認してください',
  AI_DISABLED: 'AI分類が無効です',
  AI_ERROR: 'AI処理に失敗しました',
  AI_BUDGET_EXHAUSTED: 'AI利用上限に達しました',
  AI_INPUT_TOO_LARGE: '本文がAI判定の上限を超えています',
  AI_RESULT_UNKNOWN: 'AIの結果を確定できませんでした',
  INVALID_AI_OUTPUT: 'AIの回答形式を確認してください',
  LOW_CONFIDENCE: '判定の確信度が低いため確認が必要です',
  HUMAN_REVIEW_REQUESTED: 'AIが担当者の確認を求めています',
  AMBIGUOUS_CONTENT: '内容が曖昧なため確認が必要です',
  BACKLOG_IMPORT: '保留メールとして取り込まれました',
}
const formatDate = (date: Date | null) =>
  date
    ? new Intl.DateTimeFormat('ja-JP', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Tokyo',
      }).format(date)
    : '日時不明'
</script>

<template>
  <YamabikoShell>
    <template #actions>
      <UBadge color="neutral" variant="subtle">管理画面</UBadge>
      <UButton v-if="loggedIn" color="neutral" variant="outline" @click="logout"
        >ログアウト</UButton
      >
    </template>
    <div class="page-heading">
      <div>
        <p class="eyebrow">INQUIRIES</p>
        <h1>お問い合わせ</h1>
        <p>届いた内容を確認して、次の対応へ。</p>
      </div>
      <span role="status" class="muted"
        >{{ state }}<span v-if="role">（{{ role }}）</span></span
      >
    </div>
    <p v-if="!enabled" class="demo-banner">
      接続は無効です。ローカル開発手順で接続先を設定してください。
    </p>
    <section v-else-if="!role" class="inbox login-panel">
      <h2>管理画面にログイン</h2>
      <p class="muted">登録されたGoogleアカウントでログインしてください。</p>
      <UButton v-if="!loggedIn" :loading="busy" @click="login"
        >Googleでログイン</UButton
      >
    </section>
    <p v-if="error" role="alert" class="review-notice">{{ error }}</p>
    <template v-if="role">
      <AutoReplySettings
        v-if="role === 'ADMIN'"
        :load="loadAutoReplyTemplate"
        :save="saveAutoReplyTemplate"
      />
      <section class="metrics" aria-label="受付状況">
        <article class="metric">
          <span>表示対象</span
          ><strong>{{ inquiries.length }}<small>件</small></strong>
          <p>最大50件を取得</p>
        </article>
        <article class="metric">
          <span>確認待ち</span
          ><strong>{{ reviewCount }}<small>件</small></strong>
          <p>取得した問い合わせ内</p>
        </article>
        <article class="metric">
          <span>受信予約</span
          ><strong
            >{{ status?.reservedCount ?? '—'
            }}<small>/ {{ status?.dailyInboundLimit ?? '—' }}通</small></strong
          >
          <p>最終更新日の予約数</p>
        </article>
      </section>
      <section class="demo-banner mb-6" aria-label="受信処理">
        <h2>
          受信処理：{{
            status?.state === 'PAUSED'
              ? '停止中'
              : status?.state === 'LIMIT_REACHED'
                ? '上限到達'
                : status?.state === 'RUNNING'
                  ? '稼働中'
                  : '状態不明'
          }}
        </h2>
        <p v-if="status?.state === 'PAUSED'">
          新しいメールの取り込みは停止中です。保存済みの履歴の閲覧・下書き作成は継続できます。
        </p>
        <details
          v-if="role === 'ADMIN' && status?.state === 'PAUSED'"
          class="mt-3"
        >
          <summary>受信再開の手続き</summary>
          <form
            class="space-y-3 mt-3"
            @submit.prevent="resume(reason, resumeMode)"
          >
            <p>
              再開しても当日の使用数は戻りません。保留分の自動返信は行いません。
            </p>
            <label class="reply-label"
              >再開方法<select v-model="resumeMode">
                <option value="BACKLOG">保留分を取り込む</option>
                <option value="SKIP">
                  停止中の区間を対象外にする（欠測が残ります）
                </option>
              </select></label
            >
            <label class="reply-label"
              >再開理由<textarea v-model="reason" required maxlength="500" />
            </label>
            <UButton type="submit" :loading="busy" :disabled="!reason.trim()"
              >再開を依頼</UButton
            >
          </form>
        </details>
      </section>
      <section class="inbox" aria-labelledby="inbox-title">
        <div class="section-heading">
          <h2 id="inbox-title">問い合わせ一覧</h2>
          <span class="muted" aria-live="polite"
            >{{ filtered.length }}件表示</span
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
        <ul v-if="filtered.length" class="inquiry-list">
          <li v-for="entry in filtered" :key="entry.id" class="inquiry-card">
            <div class="card-content">
              <div class="card-meta">
                <UBadge color="neutral" variant="subtle">{{
                  categoryLabel(entry.category)
                }}</UBadge><UBadge
                  v-if="entry.needsReview"
                  color="warning"
                  variant="subtle"
                  >確認待ち</UBadge
                ><span v-else class="muted">{{
                  entry.status === 'NEW' ? '未対応' : entry.status
                }}</span
                ><time>{{ formatDate(entry.firstReceivedAt) }}</time>
              </div>
              <h3>{{ entry.subject }}</h3>
              <p>{{ entry.summary }}</p>
              <span class="sender">{{
                entry.senderName || entry.senderEmail || '送信者不明'
              }}</span>
            </div>
            <UButton
              color="neutral"
              variant="outline"
              size="xl"
              :aria-label="`${entry.subject}の詳細を見る`"
              @click="selectInquiry(entry.id)"
              >詳細を見る</UButton
            >
          </li>
        </ul>
        <div v-else class="empty-state">
          <h3>
            {{
              inquiries.length
                ? '条件に合う問い合わせがありません'
                : '問い合わせはありません。'
            }}
          </h3>
          <UButton
            v-if="inquiries.length"
            color="neutral"
            variant="outline"
            @click="resetFilters"
            >絞り込みを解除</UButton
          >
        </div>
      </section>
      <UModal
        :open="Boolean(selected)"
        :title="selected?.subject ?? '問い合わせ詳細'"
        description="メールの履歴と返信の下書き"
        :ui="{ content: 'sm:max-w-3xl' }"
        @update:open="
          (open) => {
            if (!open) closeDetail()
          }
        "
      >
        <template #body>
          <div v-if="selected" class="detail-content">
            <p class="review-notice">
              自動返信：{{
                replyStateLabels[selected.autoReplyState] ??
                selected.autoReplyState
              }}
            </p>
            <ul
              v-if="selected.needsReview && selected.reviewReasons.length"
              class="review-notice"
            >
              <li v-for="item in selected.reviewReasons" :key="item">
                {{ reviewReasonLabels[item] ?? item }}
              </li>
            </ul>
            <h3 class="text-lg font-bold">メールのやり取り</h3>
            <ol v-if="messages.length" class="space-y-4">
              <li
                v-for="message in messages"
                :key="message.id"
                class="rounded border p-4"
              >
                <div class="flex flex-wrap justify-between gap-2">
                  <strong>{{
                    message.direction === 'OUTBOUND' ? '送信' : '受信'
                  }}</strong>
                  <time
                    v-if="message.internalDate"
                    :datetime="message.internalDate.toISOString()"
                  >
                    {{ formatDate(message.internalDate) }}
                  </time>
                  <span v-else>日時不明</span>
                </div>
                <p v-if="message.subject" class="mt-2 font-medium">
                  {{ message.subject }}
                </p>
                <p class="mt-3 whitespace-pre-wrap break-words">
                  {{ message.textBody || '本文なし' }}
                </p>
                <section
                  v-if="message.aiResult"
                  class="mt-4 space-y-1 border-t pt-3 text-sm"
                >
                  <h4 class="font-semibold">AI分類</h4>
                  <p>分類：{{ message.aiResult.category }}</p>
                  <p>
                    確信度：{{ Math.round(message.aiResult.confidence * 100) }}%
                  </p>
                  <p>要約：{{ message.aiResult.summary }}</p>
                  <p v-if="message.aiResult.senderName">
                    氏名：{{ message.aiResult.senderName }}
                  </p>
                  <p>判定理由：{{ message.aiResult.reason }}</p>
                </section>
                <p v-if="message.reviewReason" class="mt-3 text-sm font-medium">
                  要確認：{{
                    reviewReasonLabels[message.reviewReason] ??
                    message.reviewReason
                  }}
                </p>
              </li>
            </ol>
            <p v-else>この問い合わせに記録されたメールはありません。</p>

            <ReplyDraftEditor
              v-if="role === 'ADMIN' || role === 'OPERATOR'"
              :key="selected.id"
              ref="editor"
              :inquiry="selected"
              :load-draft="loadDraft"
              :save-draft="saveDraft"
            />
            <p v-else class="muted">
              閲覧権限では下書きの作成・編集はできません。
            </p>
          </div>
        </template>
        <template #footer>
          <div v-if="discardPrompt" class="space-y-2">
            <p>未保存の変更を破棄して閉じますか？</p>
            <div class="reply-actions">
              <UButton
                color="neutral"
                variant="outline"
                @click="discardPrompt = false"
                >編集を続ける</UButton
              ><UButton color="error" @click="discardAndClose"
                >変更を破棄して閉じる</UButton
              >
            </div>
          </div>
          <UButton v-else color="neutral" variant="outline" @click="closeDetail"
            >閉じる</UButton
          >
        </template>
      </UModal>
    </template>
    <footer class="page-footer"><NuxtLink to="/">デモ画面へ</NuxtLink></footer>
  </YamabikoShell>
</template>
