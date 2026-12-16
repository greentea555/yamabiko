<script setup lang="ts">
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
} = useWorkspace()
const reason = ref('')
const resumeMode = ref<'BACKLOG' | 'SKIP'>('BACKLOG')
const reviewReasonLabels: Record<string, string> = {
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
  <main class="mx-auto max-w-5xl space-y-6 p-6">
    <h1 class="text-2xl font-bold">yamabiko 管理画面</h1>
    <p v-if="!enabled">
      接続は無効です。ローカル開発手順で接続先を設定してください。
    </p>
    <template v-else>
      <p role="status">
        {{ state }}<span v-if="role">（{{ role }}）</span>
      </p>
      <UButton v-if="!loggedIn" :loading="busy" @click="login"
        >Googleでログイン</UButton
      >
      <UButton v-else @click="logout">ログアウト</UButton>
      <p v-if="error" role="alert">{{ error }}</p>
      <section v-if="role" class="space-y-4">
        <h2 class="text-xl font-bold">受信処理</h2>
        <p v-if="status">
          {{ status.state }} ／ 最終更新日の予約 {{ status.reservedCount }} /
          {{ status.dailyInboundLimit }} 通
        </p>
        <p v-else>状態データがありません。</p>
        <form
          v-if="role === 'ADMIN' && status?.state === 'PAUSED'"
          class="space-y-3"
          @submit.prevent="resume(reason, resumeMode)"
        >
          <p>
            再開しても当日の使用数は戻りません。保留分の自動返信は行いません。
          </p>
          <label class="block"
            >再開方法
            <select v-model="resumeMode" class="block border p-2">
              <option value="BACKLOG">保留分を取り込む</option>
              <option value="SKIP">
                停止中の区間を対象外にする（欠測が残ります）
              </option>
            </select>
          </label>
          <label class="block"
            >再開理由<textarea
              v-model="reason"
              required
              maxlength="500"
              class="block w-full border p-2"
            />
          </label>
          <UButton type="submit" :loading="busy" :disabled="!reason.trim()"
            >再開を依頼</UButton
          >
        </form>
        <h2 class="text-xl font-bold">問い合わせ（最大50件）</h2>
        <p v-if="!inquiries.length">問い合わせはありません。</p>
        <div
          v-else
          class="grid gap-6 md:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.2fr)]"
        >
          <ul class="divide-y rounded border">
            <li v-for="entry in inquiries" :key="entry.id">
              <button
                class="min-h-16 w-full p-4 text-left hover:bg-gray-50 focus-visible:outline-2"
                :aria-pressed="selectedInquiryId === entry.id"
                @click="selectInquiry(entry.id)"
              >
                <span class="block font-semibold">{{ entry.subject }}</span>
                <span class="mt-1 block text-sm">
                  {{ entry.senderName || entry.senderEmail || '送信者不明' }}
                  <span v-if="entry.category">／{{ entry.category }}</span>
                  <span v-if="entry.status">／{{ entry.status }}</span>
                </span>
                <span v-if="entry.needsReview" class="mt-2 block font-medium">
                  確認が必要
                </span>
                <span v-if="entry.summary" class="mt-2 block text-sm">
                  {{ entry.summary }}
                </span>
                <span class="mt-2 block text-sm text-gray-600">
                  {{ formatDate(entry.firstReceivedAt) }}
                </span>
              </button>
            </li>
          </ul>
          <section
            v-if="selectedInquiryId"
            class="space-y-4"
            aria-live="polite"
          >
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
          </section>
          <p v-else class="self-start">
            問い合わせを選ぶと、メールのやり取りを表示します。
          </p>
        </div>
      </section>
    </template>
    <NuxtLink to="/">デモ画面へ</NuxtLink>
  </main>
</template>
