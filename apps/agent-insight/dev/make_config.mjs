// 開發用：產生假 Token 與假密碼的設定檔。用法：node dev/make_config.mjs <輸出路徑> <baseUrl> <token> <密碼>
import { randomBytes, scryptSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const [out, baseUrl, apiToken, password] = process.argv.slice(2)
const salt = randomBytes(16)
const passwordHash = `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 32).toString('hex')}`
writeFileSync(out, JSON.stringify({ ingest: { baseUrl, apiToken }, admin: { passwordHash }, scan: { intervalMinutes: 10 } }, null, 2))
