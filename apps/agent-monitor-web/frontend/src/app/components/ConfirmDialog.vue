<script setup lang="ts">
// 通用確認對話框：刪除、重設等不可復原操作前使用。
defineProps<{ title: string; message: string; confirmText?: string; danger?: boolean; busy?: boolean }>()
defineEmits<{ confirm: []; cancel: [] }>()
</script>

<template>
  <div class="modal-backdrop" data-testid="confirm-backdrop" @click.self="$emit('cancel')" @keydown.esc="$emit('cancel')">
    <div class="modal card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" data-testid="confirm-dialog">
      <h3 id="confirm-title">{{ title }}</h3>
      <p>{{ message }}</p>
      <div class="actions">
        <button type="button" class="btn" data-testid="confirm-cancel" @click="$emit('cancel')">取消</button>
        <button type="button" class="btn primary" :class="{ danger }" :disabled="busy" data-testid="confirm-ok" @click="$emit('confirm')">
          {{ confirmText ?? '確定' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.danger { background: var(--danger); border-color: var(--danger); }
.danger:hover:not(:disabled) { background: var(--danger) !important; border-color: var(--danger) !important; filter: brightness(0.92); }
</style>
