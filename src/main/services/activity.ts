import { listBlocked } from './blocklist'
import { cacheUsage } from './cacheQuota'
import { listHistory } from './library'
import { readStore, writeStore } from './store'

/**
 * 底部状态栏的数据源。
 *
 * - 看过多少：观看历史分组数（同一部剧在多个源上看过算一条）
 * - 加黑多少：黑名单条数
 * - 缓存大小：cache.db 里 kv + img + list_cache 的字节数
 * - 今日使用时长：应用运行时间按天累计（存 usage-stats，跨天自动归零）
 * - 正在干什么：渲染进程每次切页面 / 开始播放都上报一次
 */

const USAGE = 'usage-stats'
const TICK_MS = 15_000

interface UsageRecord {
  date: string
  seconds: number
}

let activity = '正在启动'
let lastTick = Date.now()
let timer: ReturnType<typeof setInterval> | null = null

function today(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

async function bump(seconds: number): Promise<void> {
  if (seconds <= 0) return
  const rec = await readStore<UsageRecord>(USAGE, { date: today(), seconds: 0 })
  if (rec.date !== today()) {
    rec.date = today()
    rec.seconds = 0
  }
  rec.seconds += seconds
  writeStore(USAGE, rec)
}

/** 应用启动时开表：每 15 秒把这段时间累加进当天 */
export function startActivityClock(): void {
  lastTick = Date.now()
  if (timer) return
  timer = setInterval(() => {
    const now = Date.now()
    const delta = Math.min(120, Math.round((now - lastTick) / 1000))
    lastTick = now
    void bump(delta)
  }, TICK_MS)
}

/** 关窗前把最后一段零头补上 */
export function flushActivityClock(): void {
  const now = Date.now()
  const delta = Math.round((now - lastTick) / 1000)
  lastTick = now
  void bump(delta)
}

export function setActivity(text: string): void {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 96)
  if (clean) activity = clean
}

export interface StatusSnapshot {
  watched: number
  blocked: number
  cacheBytes: number
  todaySeconds: number
  activity: string
}

export async function statusSnapshot(): Promise<StatusSnapshot> {
  const [history, blocked] = await Promise.all([listHistory(), listBlocked()])
  const usage = cacheUsage()
  const rec = await readStore<UsageRecord>(USAGE, { date: today(), seconds: 0 })
  const base = rec.date === today() ? rec.seconds : 0
  const live = Math.max(0, Math.round((Date.now() - lastTick) / 1000))
  return {
    watched: history.length,
    blocked: blocked.length,
    cacheBytes: usage.total,
    todaySeconds: base + live,
    activity
  }
}