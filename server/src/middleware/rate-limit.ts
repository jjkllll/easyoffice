/** 进程内固定窗口频控（单实例部署够用；多实例时再换 Redis/CloudBase 计数）。 */
export class RateLimiter {
  private buckets = new Map<string, number[]>()

  constructor(private readonly now: () => number = Date.now) {}

  /** 返回 true 表示放行并记一次；false 表示超限。 */
  hit(key: string, limit: number, windowMs: number): boolean {
    const t = this.now()
    const minTime = t - windowMs
    const list = (this.buckets.get(key) ?? []).filter((ts) => ts > minTime)
    if (list.length >= limit) {
      this.buckets.set(key, list)
      return false
    }
    list.push(t)
    this.buckets.set(key, list)
    if (this.buckets.size > 10_000) this.cleanup(minTime)
    return true
  }

  reset(key?: string) {
    if (key) this.buckets.delete(key)
    else this.buckets.clear()
  }

  private cleanup(minTime: number) {
    for (const [key, list] of this.buckets) {
      const kept = list.filter((ts) => ts > minTime)
      if (kept.length === 0) this.buckets.delete(key)
      else this.buckets.set(key, kept)
    }
  }
}
