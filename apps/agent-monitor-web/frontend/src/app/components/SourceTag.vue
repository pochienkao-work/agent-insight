<script setup lang="ts">
import { computed } from 'vue'
import { sourceLabel } from '../format'
import { isSourceId } from '../../shared/sources'
import AgentLogo from './AgentLogo.vue'

const props = defineProps<{ source: string }>()
const label = computed(() => sourceLabel(props.source))
</script>

<template>
  <!-- 名稱文字一定會顯示；未知來源不顯示 logo -->
  <span class="source-tag" data-testid="source-tag"><AgentLogo v-if="isSourceId(source)" :source="source" />{{ label }}</span>
</template>

<style scoped>
.source-tag { display: inline-flex; align-items: center; gap: 5px; padding: 0 7px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--hover); color: var(--text); white-space: nowrap; }
</style>
