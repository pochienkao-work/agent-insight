import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  server: { port: 5183, strictPort: true },
  test: { include: ['tests/**/*.test.ts'] }
})
