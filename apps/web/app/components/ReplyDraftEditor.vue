<script setup lang="ts">
import {
  REPLY_BODY_LIMIT,
  type ReplyDraft,
  type ReplyDraftInput,
} from '@yamabiko/domain'
const props = defineProps<{
  inquiry: {
    id: string
    subject: string
    senderEmail: string
    version: number | null
  }
  loadDraft: (id: string) => Promise<ReplyDraft | null>
  saveDraft: (id: string, input: ReplyDraftInput) => Promise<number>
}>()
const body = ref('')
const savedBody = ref('')
const baseVersion = ref<number | null>(null)
const revision = ref(0)
const loading = ref(true)
const saving = ref(false)
const loaded = ref(false)
const notice = ref('')
const error = ref('')
const preview = ref(false)
const dirty = computed(() => body.value !== savedBody.value)
const stale = computed(() => baseVersion.value !== props.inquiry.version)
const canSave = computed(
  () =>
    loaded.value &&
    !loading.value &&
    !saving.value &&
    !stale.value &&
    baseVersion.value !== null &&
    body.value.length <= REPLY_BODY_LIMIT,
)
let disposed = false
onScopeDispose(() => {
  disposed = true
})
function acknowledgeLatest() {
  baseVersion.value = props.inquiry.version
  preview.value = false
}
async function reload() {
  loading.value = true
  error.value = ''
  try {
    const draft = await props.loadDraft(props.inquiry.id)
    if (disposed) return
    body.value = savedBody.value = draft?.body ?? ''
    baseVersion.value = draft?.baseVersion ?? props.inquiry.version
    revision.value = draft?.revision ?? 0
    loaded.value = true
    notice.value = draft ? '保存済みの下書きを読み込みました。' : ''
  } catch {
    if (!disposed)
      error.value =
        '下書きを読み込めませんでした。権限と接続を確認して再読込してください。'
  } finally {
    if (!disposed) loading.value = false
  }
}
async function save() {
  if (!canSave.value || baseVersion.value === null) return
  saving.value = true
  error.value = notice.value = ''
  const text = body.value
  try {
    const next = await props.saveDraft(props.inquiry.id, {
      body: text,
      baseVersion: baseVersion.value,
      revision: revision.value,
    })
    if (disposed) return
    revision.value = next
    savedBody.value = text
    notice.value = '下書きを保存しました。メールは送信していません。'
  } catch (cause) {
    if (!disposed)
      error.value =
        cause instanceof Error &&
        [
          '別の画面で下書きが更新されています。再読込して確認してください。',
          '新しいやり取りがあります。内容を確認してから保存してください。',
          '下書きの利用権限がありません',
        ].includes(cause.message)
          ? cause.message
          : '保存できませんでした。権限・接続・最新のやり取りを確認してください。'
  } finally {
    if (!disposed) saving.value = false
  }
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value) event.preventDefault()
}
onMounted(() => {
  void reload()
  window.addEventListener('beforeunload', beforeUnload)
})
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
defineExpose({ dirty })
</script>

<template>
  <section class="reply-editor" aria-labelledby="reply-title">
    <h3 id="reply-title">返信の下書き</h3>
    <p class="muted">
      この下書きは自分だけが閲覧・編集できます。保存やプレビューでは送信されません。
    </p>
    <p v-if="loading" role="status">下書きを読み込み中…</p>
    <p v-if="error" role="alert" class="review-notice">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="dirty" class="muted">未保存の変更があります。</p>
    <div v-if="loaded && stale" class="review-notice" role="status">
      <p>
        新しいやり取りがあります。履歴を確認してください。入力内容は保持しています。
      </p>
      <UButton
        v-if="inquiry.version !== null"
        color="neutral"
        variant="outline"
        :disabled="saving"
        @click="acknowledgeLatest"
        >最新のやり取りを確認しました</UButton
      >
    </div>
    <label class="reply-label"
      >返信本文
      <textarea
        v-model="body"
        rows="8"
        :maxlength="REPLY_BODY_LIMIT"
        :disabled="!loaded || loading || saving"
      />
    </label>
    <div class="reply-actions">
      <span class="muted">{{ body.length }} / {{ REPLY_BODY_LIMIT }}文字</span>
      <UButton :disabled="!canSave" :loading="saving" @click="save"
        >下書きを保存</UButton
      >
      <UButton
        color="neutral"
        variant="outline"
        :disabled="!loaded || loading || !body.trim()"
        @click="preview = !preview"
        >{{ preview ? 'プレビューを閉じる' : '本文をプレビュー' }}</UButton
      >
      <UButton
        v-if="!dirty"
        color="neutral"
        variant="ghost"
        :disabled="loading || saving"
        @click="reload"
        >保存済みを再読込</UButton
      >
    </div>
    <section
      v-if="preview"
      class="reply-preview"
      aria-label="返信本文のプレビュー"
    >
      <h4 class="font-semibold">返信本文のプレビュー</h4>
      <p class="muted">問い合わせ：{{ inquiry.subject }}</p>
      <p class="mail-body">{{ body }}</p>
      <p class="muted">
        送信機能は準備中です。宛先・団体の送信元・署名を含む送信前確認は、送信機能の追加後に利用できます。
      </p>
    </section>
  </section>
</template>
