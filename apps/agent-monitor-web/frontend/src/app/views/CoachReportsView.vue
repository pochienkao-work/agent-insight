<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { adminApi, coachAdminApi } from '../admin-api'
import { errorMessage } from '../api'
import { coachApi } from '../coach-api'
import { fmtDateTime } from '../format'
import { isAdmin } from '../session'
import type { AdminUser, CoachReportMeta, CoachTeam } from '../../shared/web'

const reports = ref<CoachReportMeta[]>([])
const users = ref<AdminUser[]>([])
const teams = ref<CoachTeam[]>([])
const type = ref<'individual' | 'team' | 'organization'>('individual')
const userId = ref('')
const teamId = ref('')
const error = ref('')
const notice = ref('')
const busy = ref(false)
const simulated = ref(false)
const loaded = ref(false)

const TYPE_LABEL = { individual: '個人報告', team: 'Team 報告', organization: 'Organization 報告' } as const

async function load() {
  try {
    reports.value = (isAdmin.value ? await coachApi.allReports() : await coachApi.myReports()).reports
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
onMounted(async () => {
  coachApi.env().then((e) => (simulated.value = e.simulated)).catch(() => {})
  await load()
  if (isAdmin.value) {
    try {
      ;[users.value, teams.value] = await Promise.all([adminApi.users(), coachAdminApi.teams()])
    } catch (e) {
      error.value = errorMessage(e)
    }
  }
})

async function generate() {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    let r: CoachReportMeta
    if (!isAdmin.value) r = await coachApi.createMyReport()
    else if (type.value === 'individual') {
      if (!userId.value) throw new Error('請選擇使用者')
      r = await coachApi.createReport({ type: 'individual', userId: Number(userId.value) })
    } else if (type.value === 'team') {
      if (!teamId.value) throw new Error('請選擇團隊')
      r = await coachApi.createReport({ type: 'team', teamId: Number(teamId.value) })
    } else r = await coachApi.createReport({ type: 'organization' })
    notice.value = `已產生報告 #${r.id}`
    await load()
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
const period = (r: CoachReportMeta) => (r.periodFrom && r.periodTo ? `${fmtDateTime(r.periodFrom).slice(0, 10)} ～ ${fmtDateTime(r.periodTo).slice(0, 10)}` : '—')
</script>

<template>
  <h2 class="page-title">報告</h2>
  <div v-if="simulated" class="banner warn" data-testid="simulated">模擬資料：此環境使用示範／模擬資料，產出的報告會標示「模擬」。</div>
  <p class="muted lead">
    報告是產製當下的<strong>快照</strong>：保留產製時間、資料期間、批次、規則與公式版本。同一批次、同一對象重新產製，內容（不含產製時間）完全一致。
    Team 與 Organization 報告只有彙總；人數不足時不顯示任何彙總值。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>

  <div class="card block">
    <form class="gen" data-testid="gen-form" @submit.prevent="generate">
      <template v-if="isAdmin">
        <label>類型
          <select v-model="type" data-testid="type">
            <option value="individual">個人報告</option><option value="team">Team 報告</option><option value="organization">Organization 報告</option>
          </select>
        </label>
        <label v-if="type === 'individual'">使用者
          <select v-model="userId" data-testid="user"><option value="">選擇…</option><option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}</option></select>
        </label>
        <label v-if="type === 'team'">團隊
          <select v-model="teamId" data-testid="team"><option value="">選擇…</option><option v-for="t in teams" :key="t.id" :value="String(t.id)">{{ t.name }}</option></select>
        </label>
      </template>
      <button type="submit" class="btn primary" :disabled="busy" data-testid="generate">{{ isAdmin ? '產生報告' : '產生我的個人報告' }}</button>
    </form>
  </div>

  <div class="card block">
    <table v-if="reports.length" class="table" data-testid="report-table">
      <thead><tr><th>#</th><th>類型</th><th>對象</th><th>資料期間</th><th>批次／規則</th><th>產製</th><th>內容雜湊</th><th>匯出</th></tr></thead>
      <tbody>
        <tr v-for="r in reports" :key="r.id" :data-testid="`report-${r.id}`">
          <td>{{ r.id }}<span v-if="r.simulated" class="tag warn" data-testid="sim-tag">模擬</span></td>
          <td>{{ TYPE_LABEL[r.type] }}</td>
          <td><code v-if="r.subjectCode">{{ r.subjectCode }}</code><span v-else-if="r.teamId">團隊 #{{ r.teamId }}</span><span v-else>全體</span></td>
          <td>{{ period(r) }}</td>
          <td>#{{ r.runId ?? '—' }}／v{{ r.ruleVersion ?? '—' }}</td>
          <td>{{ fmtDateTime(r.generatedAt) }}（{{ r.generatedBy }}）</td>
          <td><code>{{ r.contentHash }}</code></td>
          <td class="ex">
            <a :href="coachApi.reportExportUrl(r.id, 'html')" target="_blank" rel="noopener" data-testid="export-html">列印版 (HTML)</a>
            <a :href="coachApi.reportExportUrl(r.id, 'md')" download data-testid="export-md">Markdown</a>
            <a :href="coachApi.reportExportUrl(r.id, 'json')" download data-testid="export-json">JSON</a>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="empty">還沒有任何報告。</div>
    <p class="muted small">列印版可用瀏覽器「列印 → 另存為 PDF」；版面為 A4。</p>
  </div>
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.gen { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
.gen label { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.ex { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
code { font-size: 12px; }
</style>
