import type { ScanSummary } from './scanner'

export interface SchedulerDeps {
  /** 取得目前的掃描間隔（分鐘）；每次排程時重新讀取，所以設定變更會在下一輪生效 */
  getIntervalMinutes: () => Promise<number> | number
  /** 確保資料庫可用（連不上時會嘗試重連）；回傳是否就緒 */
  ensureDatabase: () => Promise<boolean>
  runScan: () => Promise<ScanSummary>
  onResult?: (r: { ok: true; summary: ScanSummary } | { ok: false; reason: string }) => void
}

/**
 * 定時掃描排程。啟動後立即執行一次，之後每隔設定的間隔執行一次。
 * 資料庫連不上時，每個週期都會自動再嘗試連線（spec：3 次重試失敗後，下一個掃描週期再自動嘗試）。
 */
export class ScanScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = true
  private ticking = false

  constructor(private readonly deps: SchedulerDeps) {}

  get isActive(): boolean {
    return !this.stopped
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    void this.tick()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** 設定的間隔變更後呼叫：以新的間隔重新計時 */
  async reschedule(): Promise<void> {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    await this.scheduleNext()
  }

  /** 立即執行一次（不影響既有排程以外的行為） */
  async runNow(): Promise<void> {
    await this.runOnce()
  }

  private async scheduleNext(): Promise<void> {
    if (this.stopped) return
    const minutes = await this.deps.getIntervalMinutes()
    if (this.stopped) return
    this.timer = setTimeout(() => void this.tick(), Math.max(1, minutes) * 60_000)
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.ticking) return
    this.ticking = true
    try {
      await this.runOnce()
    } finally {
      this.ticking = false
      await this.scheduleNext()
    }
  }

  private async runOnce(): Promise<void> {
    try {
      if (!(await this.deps.ensureDatabase())) {
        this.deps.onResult?.({ ok: false, reason: '資料庫尚未就緒，等待下一個週期' })
        return
      }
      const summary = await this.deps.runScan()
      this.deps.onResult?.({ ok: true, summary })
    } catch (e) {
      this.deps.onResult?.({ ok: false, reason: (e as Error).message })
    }
  }
}
