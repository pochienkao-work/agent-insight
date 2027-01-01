// 以乾淨環境啟動 electron-vite。
// 某些終端機（例如 VS Code 內建終端）會設定 ELECTRON_RUN_AS_NODE=1，
// 導致 Electron 被當成 Node 執行而無法開啟視窗，所以啟動前先移除。
import { spawn } from 'node:child_process'

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn('pnpm', ['exec', 'electron-vite', ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
  shell: true
})
child.on('exit', (code) => process.exit(code ?? 0))
