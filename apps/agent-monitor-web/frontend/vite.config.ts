/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 開發時把 /api 代理到後端（預設 127.0.0.1:8000）
const apiTarget = process.env.AMW_API_TARGET || 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: { '/api': { target: apiTarget, changeOrigin: false } }
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts']
  }
})
