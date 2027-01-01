<script setup lang="ts">
import { currentUser } from '../session'
</script>

<template>
  <h2 class="page-title">我的電腦</h2>
  <div class="card">
    <h3>所屬電腦與帳號</h3>
    <p class="muted small">你能查詢的資料，僅限於以下電腦名稱與電腦帳號所產生的 Agent 使用紀錄。如需調整請聯絡系統管理者。</p>
    <table v-if="currentUser?.machines.length" class="table" data-testid="my-machines">
      <thead><tr><th>電腦名稱</th><th>電腦帳號</th></tr></thead>
      <tbody>
        <tr v-for="m in currentUser.machines" :key="m.hostname + '|' + m.osUser">
          <td>{{ m.hostname }}</td>
          <td>{{ m.osUser }}</td>
        </tr>
      </tbody>
    </table>
    <div v-else class="muted" data-testid="my-machines-empty">尚未設定對應，請聯絡系統管理者。</div>
  </div>
</template>

<style scoped>
.small { font-size: 12px; margin-top: 0; }
</style>
