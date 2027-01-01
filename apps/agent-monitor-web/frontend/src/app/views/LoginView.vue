<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { errorMessage } from '../api'
import { safeRedirect } from '../router'
import { login } from '../session'

const route = useRoute()
const router = useRouter()
const account = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)

async function submit() {
  if (busy.value) return
  error.value = ''
  if (!account.value.trim() || !password.value) {
    error.value = '請輸入帳號與密碼'
    return
  }
  busy.value = true
  try {
    await login(account.value.trim(), password.value)
    await router.replace(safeRedirect(route.query.redirect))
  } catch (e) {
    error.value = errorMessage(e)
    password.value = ''
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="login-wrap">
    <form class="card login" data-testid="login-form" @submit.prevent="submit">
      <h1 class="login-title">Agent Coaching Web</h1>
      <p class="muted small">請登入以查詢 AI Agent 使用狀況。</p>
      <label class="field">
        <span>帳號</span>
        <input v-model="account" type="text" autocomplete="username" autofocus data-testid="login-account" />
      </label>
      <label class="field">
        <span>密碼</span>
        <input v-model="password" type="password" autocomplete="current-password" data-testid="login-password" />
      </label>
      <div v-if="error" class="msg error" role="alert" data-testid="login-error">{{ error }}</div>
      <button type="submit" class="btn primary block" :disabled="busy" data-testid="login-submit">{{ busy ? '登入中…' : '登入' }}</button>
      <p class="muted small hint">忘記密碼請聯絡系統管理者重設。</p>
    </form>
  </div>
</template>

<style scoped>
.login-wrap { min-height: 100vh; display: grid; place-items: center; padding: 16px; }
.login { width: min(380px, 100%); display: flex; flex-direction: column; gap: 12px; padding: 28px; }
.login-title { margin: 0; font-size: 20px; font-weight: 700; }
.small { font-size: 12px; margin: 0; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 600; }
.field input { width: 100%; }
.block { width: 100%; padding: 8px 14px; }
.hint { text-align: center; }
</style>
