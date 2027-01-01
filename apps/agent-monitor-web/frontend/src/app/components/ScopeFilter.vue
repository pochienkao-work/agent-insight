<script setup lang="ts">
// 管理者專用：把查詢縮小到某位 Web 使用者或某台電腦（預設全部）。
import { computed, onMounted, ref } from 'vue'
import { api, errorMessage } from '../api'
import { adminScope, resetScope } from '../scope-filter'
import type { AdminUser, KnownMachine } from '../../shared/web'

const users = ref<AdminUser[]>([])
const machines = ref<KnownMachine[]>([])
const error = ref('')

const hostnames = computed(() => [...new Set(machines.value.map((m) => m.hostname))].sort((a, b) => a.localeCompare(b)))
const active = computed(() => !!adminScope.user || !!adminScope.hostname)

onMounted(async () => {
  try {
    const [u, m] = await Promise.all([api<AdminUser[]>('/admin/users'), api<KnownMachine[]>('/admin/known-machines')])
    users.value = u
    machines.value = m
  } catch (e) {
    error.value = errorMessage(e)
  }
})
</script>

<template>
  <div class="scope-filter" data-testid="scope-filter">
    <span class="lead muted">範圍</span>
    <label>使用者
      <select v-model="adminScope.user" data-testid="scope-user">
        <option value="">全部</option>
        <option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}（{{ u.account }}）</option>
      </select>
    </label>
    <label>電腦
      <select v-model="adminScope.hostname" data-testid="scope-host">
        <option value="">全部</option>
        <option v-for="h in hostnames" :key="h" :value="h">{{ h }}</option>
      </select>
    </label>
    <button v-if="active" class="btn" type="button" data-testid="scope-reset" @click="resetScope">清除</button>
    <span v-if="error" class="muted small" role="alert">{{ error }}</span>
  </div>
</template>

<style scoped>
.scope-filter { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 4px 12px; background: var(--panel); border-radius: 999px; box-shadow: var(--shadow-card); font-size: 13px; }
.lead { font-weight: 600; font-size: 12px; }
label { display: inline-flex; align-items: center; gap: 6px; }
select { max-width: 200px; }
.btn { margin-left: 0; }
.small { font-size: 12px; }
</style>
