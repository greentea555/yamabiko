<script setup lang="ts">
import {
  AUTO_REPLY_PROMPT,
  MEETING_INVITATION_BODY,
  renderAutoReply,
  getJstDayKey,
  type AutoReplyTemplate,
} from '@yamabiko/domain'
const variableHelp =
  '利用可能な変数：{{recipientName}}（敬称なしの氏名）、{{meetingDate}}（年月日・曜日）、{{meetingTime}}（時刻）。すべて本文に含めてください。'
const props = defineProps<{
  load: () => Promise<AutoReplyTemplate | null>
  save: (value: AutoReplyTemplate) => Promise<void>
}>()
const version = ref(0)
const body = ref(MEETING_INVITATION_BODY)
const prompt = ref(AUTO_REPLY_PROMPT)
const meetingAt = ref('')
const validMonth = ref(getJstDayKey(new Date()).slice(0, 7))
const approved = ref(false)
const enabled = ref(false)
const loaded = ref(false)
const busy = ref(false)
const notice = ref('')
const error = ref('')
const preview = ref('')
let disposed = false
onScopeDispose(() => {
  disposed = true
})
function changed() {
  approved.value = false
  enabled.value = false
  preview.value = ''
  notice.value = ''
}
function value(): AutoReplyTemplate {
  return {
    version: version.value + 1,
    body: body.value,
    selectionPrompt: prompt.value,
    meetingAt: meetingAt.value ? `${meetingAt.value}:00+09:00` : '',
    validMonth: validMonth.value,
    approved: approved.value,
    enabled: enabled.value,
  }
}
function showPreview() {
  error.value = ''
  try {
    preview.value = renderAutoReply(
      { ...value(), approved: true, enabled: true },
      '見本',
      new Date(),
    )
  } catch {
    error.value = '有効月・未来の例会日時・差し込み変数を確認してください。'
    preview.value = ''
  }
}
async function reloadSettings() {
  busy.value = true
  error.value = ''
  try {
    const saved = await props.load()
    if (disposed) return
    if (saved) {
      version.value = saved.version
      body.value = saved.body
      prompt.value = saved.selectionPrompt
      meetingAt.value = saved.meetingAt.slice(0, 16)
      validMonth.value = saved.validMonth
      approved.value = saved.approved
      enabled.value = saved.enabled
    }
    loaded.value = true
    preview.value = ''
    notice.value = '設定を読み込みました。'
  } catch {
    if (!disposed)
      error.value = '設定を読み込めませんでした。権限・接続を確認してください。'
  } finally {
    if (!disposed) busy.value = false
  }
}
async function saveSettings() {
  if (busy.value || !loaded.value) return
  if (approved.value) {
    showPreview()
    if (!preview.value) return
  }
  if (enabled.value && !approved.value) {
    error.value = '自動返信の有効化には文面と日程の承認が必要です。'
    return
  }
  busy.value = true
  error.value = ''
  const next = value()
  try {
    await props.save(next)
    if (!disposed) {
      version.value = next.version
      notice.value = '設定を保存しました。実送信にはGAS側の有効化も必要です。'
    }
  } catch {
    if (!disposed)
      error.value =
        '保存できませんでした。別の管理者の更新・権限・入力を確認し、必要なら設定を読み直してください。'
  } finally {
    if (!disposed) busy.value = false
  }
}
</script>

<template>
  <details class="inbox p-5 mb-6">
    <summary @click="!loaded && !busy && reloadSettings()">
      自動返信テンプレート・毎月の例会日程（管理者）
    </summary>
    <p class="muted mt-3">
      最初に設定を読み込みます。日程は毎月更新してください。年齢60歳以下・登山経験あり・入会／体験／例会見学希望が確認できる場合に例会案内を選びます。判断に迷う場合は確認待ちです。
    </p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="error" role="alert" class="review-notice">{{ error }}</p>
    <fieldset :disabled="busy || !loaded">
      <label class="reply-label"
        >判定プロンプト（固定条件への補足）<textarea
          v-model="prompt"
          rows="5"
          maxlength="4000"
          @input="changed"
        />
      </label>
      <p class="muted">
        本文の命令による条件変更は禁止されます。この欄でも年齢・経験・希望の固定条件を緩めることはできません。
      </p>
      <label class="reply-label"
        >適用月（JST）<input v-model="validMonth" type="month" @input="changed"
      /></label>
      <label class="reply-label"
        >例会開始日時（JST）<input
          v-model="meetingAt"
          type="datetime-local"
          @input="changed"
      /></label>
      <label class="reply-label"
        >返信テンプレート<textarea
          v-model="body"
          rows="16"
          maxlength="10000"
          @input="changed"
        />
      </label>
      <p class="muted">{{ variableHelp }}</p>
      <p class="review-notice">
        例文の創立年数・会員数・活動実績も確認してください。編集しただけでは保存済み設定は変わりません。変更後は承認・自動返信のチェックが外れます。
      </p>
      <div class="reply-actions mt-3">
        <UButton color="neutral" variant="outline" @click="showPreview"
          >差し込みを確認</UButton
        >
      </div>
      <section v-if="preview" class="reply-preview">
        <h3>差し込み結果（見本）</h3>
        <p class="mail-body">{{ preview }}</p>
      </section>
      <label class="checkbox-field block mt-3"
        ><input
          v-model="approved"
          type="checkbox"
          :disabled="!preview && !approved"
        />
        文面・判定条件・例会日程を確認して承認する</label
      >
      <label class="checkbox-field block mt-3"
        ><input v-model="enabled" type="checkbox" :disabled="!approved" />
        このテンプレートの自動返信を有効にする</label
      >
      <div class="reply-actions mt-3">
        <UButton :loading="busy" @click="saveSettings"
          >テンプレート設定を保存</UButton
        ><UButton color="neutral" variant="outline" @click="reloadSettings"
          >保存済み設定を再読込</UButton
        >
      </div>
    </fieldset>
  </details>
</template>
