// 敏感資料遮罩（spec agent-multisource-20261019 FR-11）。
// 資料庫是共用庫時，在寫入前把帳號密碼／金鑰／Token、信用卡號、個資（身分證字號、電話、email、地址）
// 取代為 [已遮罩:類型]。純函式、可單元測試；可重複套用，結果不變（冪等）。
//
// 已知限制（盡力而為，不保證完全消除）：
// - 地址只涵蓋常見的台灣地址樣式；姓名無法可靠辨識，不遮罩。
// - 信用卡以「13–19 位數字且通過 Luhn 檢查」判定，少數長數字可能被誤遮罩；格式特殊的卡號可能漏遮。
// - 密碼以「密碼類關鍵字＋分隔符號＋值」判定；自然語言中直接說出的密碼（例如「我的密碼是 abc」）無法辨識。
// - 內網 IP、主機名稱、私有金鑰區塊依使用者決定不在遮罩範圍內。

const tag = (type: string): string => `[已遮罩:${type}]`

// ---- 檢查碼 ----

export function luhnValid(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return digits.length > 0 && sum % 10 === 0
}

// 台灣身分證字號：英文字母對應 10–35，檢查碼權重 1,9,8,7,6,5,4,3,2,1,1
const TW_LETTER = 'ABCDEFGHJKLMNPQRSTUVXYWZIO'
export function twIdValid(id: string): boolean {
  if (!/^[A-Z][12]\d{8}$/.test(id)) return false
  const code = 10 + TW_LETTER.indexOf(id[0])
  const digits = [Math.floor(code / 10), code % 10, ...id.slice(1).split('').map(Number)]
  const weights = [1, 9, 8, 7, 6, 5, 4, 3, 2, 1, 1]
  return digits.reduce((s, d, i) => s + d * weights[i], 0) % 10 === 0
}

// ---- 規則 ----

/** 看起來是範例／佔位符而不是真值的內容，不遮罩（避免把文件中的 password=<你的密碼> 之類改掉） */
export function looksLikePlaceholder(v: string): boolean {
  const t = v.trim().replace(/^["']|["']$/g, '')
  if (t.length < 3) return true
  if (t.includes('已遮罩')) return true
  if (/^[*xX•·]+$/.test(t)) return true
  if (/^[<{$%\[(]/.test(t)) return true // <password>、${PASSWORD}、%PASSWORD%、[...]
  if (/^(null|true|false|none|undefined|nil|your[_-]|example|changeme|change-me|password)$/i.test(t)) return true
  if (/^process\.env|^os\.environ|^getenv/i.test(t)) return true
  // 程式碼中的變數、屬性存取、函式呼叫（例如 api_key = self.api_key、token = getToken()）不是真值
  if (t.includes('(')) return true
  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(t)) return true // a.b.c
  if (/^[A-Za-z]+(?:_[A-Za-z]+)+$/.test(t)) return true // snake_case／UPPER_SNAKE，不含數字
  if (/^[a-z]+(?:[A-Z][a-z]+)+$/.test(t)) return true // camelCase
  return false
}

const SECRET_WORDS = 'password|passwd|passphrase|pwd|secret|api[_-]?key|apikey|access[_-]?key|token|密碼|金鑰|密鑰'
// 關鍵字（可有前綴，如 DB_PASSWORD）＋可選引號＋ : 或 = ＋值（引號包住，或到空白／逗號／分號為止）
export const ASSIGNMENT = new RegExp(
  `((?:[A-Za-z0-9_.-]*)(?:${SECRET_WORDS})["']?\\s*(?:[:=：]|=>)\\s*)("[^"\\n]*"|'[^'\\n]*'|[^\\s,;"'\`)}\\]]+)`,
  'gi'
)
const CONNECTION_STRING = /(:\/\/[^\s:/@]+:)([^\s@/]+)(@)/g

const TOKEN_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI、Anthropic（sk-ant-…）
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g // JWT
]
const BEARER = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const CARD = /(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/g
const TW_ID = /(?<![A-Za-z0-9])[A-Z][12]\d{8}(?![A-Za-z0-9])/g
const PHONE_PATTERNS: RegExp[] = [
  /(?<![\d+])\+886[- ]?\d{1,3}(?:[- ]?\d{3,4}){2}(?!\d)/g, // +886 國碼
  /(?<!\d)09\d{2}[- ]?\d{3}[- ]?\d{3}(?!\d)/g, // 手機
  /(?<!\d)\(?0[2-8]\d?\)?[- ]?\d{3,4}[- ]?\d{4}(?!\d)/g // 市話
]
const TW_CITY = '(?:[臺台]北|新北|桃園|[臺台]中|[臺台]南|高雄|基隆|新竹|嘉義|苗栗|彰化|南投|雲林|屏東|宜蘭|花蓮|[臺台]東|澎湖|金門|連江)[縣市]'
const TW_ADDRESS = new RegExp(
  TW_CITY +
    String.raw`(?:[一-龥]{1,4}[區鄉鎮市])?[一-龥\d]{1,12}?(?:路|街|大道)` +
    String.raw`(?:[一二三四五六七八九十\d]+段)?(?:\d+巷)?(?:\d+弄)?\d+號(?:之\d+)?(?:\d+樓)?(?:之\d+)?`,
  'g'
)

/** 遮罩一段文字。沒有可遮罩的內容時回傳原字串 */
export function maskText(input: string): string {
  if (!input) return input
  let s = input

  // 1. 連線字串中的密碼
  s = s.replace(CONNECTION_STRING, (m, pre: string, pw: string, at: string) => (looksLikePlaceholder(pw) ? m : `${pre}${tag('密碼')}${at}`))

  // 2. 已知格式的金鑰／Token
  for (const re of TOKEN_PATTERNS) s = s.replace(re, tag('金鑰'))
  s = s.replace(BEARER, (m, pre: string, tok: string) => (looksLikePlaceholder(tok) ? m : `${pre}${tag('金鑰')}`))

  // 3. 密碼類欄位的值
  s = s.replace(ASSIGNMENT, (m, head: string, value: string) => {
    if (looksLikePlaceholder(value)) return m
    const isPassword = /passw|pwd|passphrase|密碼/i.test(head)
    return `${head}${tag(isPassword ? '密碼' : '金鑰')}`
  })

  // 4. email（在電話之前，避免 email 內的數字被當成電話）
  s = s.replace(EMAIL, tag('Email'))

  // 5. 信用卡號（Luhn），在電話之前
  s = s.replace(CARD, (m) => {
    const digits = m.replace(/[ -]/g, '')
    if (digits.length < 13 || digits.length > 19 || !luhnValid(digits)) return m
    // 13 位純數字且落在 2000–2049 年的毫秒時間戳範圍內，視為時間戳而不是卡號
    if (digits.length === 13 && m === digits && Number(digits) >= 946684800000 && Number(digits) <= 2524608000000) return m
    return tag('信用卡')
  })

  // 6. 身分證字號
  s = s.replace(TW_ID, (m) => (twIdValid(m) ? tag('身分證') : m))

  // 7. 電話
  for (const re of PHONE_PATTERNS) s = s.replace(re, tag('電話'))

  // 8. 地址（盡力而為）
  s = s.replace(TW_ADDRESS, tag('地址'))

  return s
}

/** 遮罩函式的型別，供 ingest 等模組注入 */
export type Masker = (text: string) => string
