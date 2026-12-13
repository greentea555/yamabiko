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
  enabled,
  login,
  logout,
  resume,
} = useWorkspace()
const reason = ref('')
const resumeMode = ref<'BACKLOG' | 'SKIP'>('BACKLOG')
</script>

<template>
  <main class="mx-auto max-w-3xl space-y-6 p-6">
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
        <ul v-if="inquiries.length">
          <li v-for="entry in inquiries" :key="entry.id">
            {{ entry.subject }}
          </li>
        </ul>
        <p v-else>問い合わせはありません。</p>
      </section>
    </template>
    <NuxtLink to="/">デモ画面へ</NuxtLink>
  </main>
</template>
