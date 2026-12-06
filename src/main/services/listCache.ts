import { kvDb } from './store'

/**
 * 列表页的本地缓存（以前在渲染进程的 localStorage 里，5 MB 配额很容易被
 * 豆瓣/资源库那种几百 KB 的列表撑爆，超了还静默失败）。
 *
 * 现在挪到 cache.db 的 `list_cache` 表：key 不变（home / hot / douban:<筛选>…），
 * value 是整段 JSON，另外存一个时间戳用来自动过期。
 */

const TABLE = `
  CREATE TABLE IF NOT EXISTS list_cache (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`

const MAX_AGE = 7 * 24 * 60 * 60 * 1000
const MAX_ROWS = 300

let ready = false

function db(): ReturnType<typeof kvDb> {
  const handle = kvDb()
  if (!handle) return null
  if (!ready) {
    try {
      handle.exec(TABLE)
      ready = true
    } catch (err) {
      console.error('[listCache] 建表失败', err)
      return null
    }
  }
  return handle
}

export interface ListCacheEntry {
  at: number
  data: unknown
}

/** 一次性把全部列表缓存给渲染进程，启动时铺一次就够 */
export function listCacheAll(): Record<string, ListCacheEntry> {
  const handle = db()
  const out: Record<string, ListCacheEntry> = {}
  if (!handle) return out
  try {
    const rows = handle.prepare('SELECT k, v, at FROM list_cache').all() as Array<{
      k: string
      v: string
      at: number
    }>
    for (const row of rows) {
      if (Date.now() - row.at > MAX_AGE) continue
      try {
        out[row.k] = { at: row.at, data: JSON.parse(row.v) as unknown }
      } catch {
        /* 坏数据跳过 */
      }
    }
  } catch (err) {
    console.error('[listCache] 读取失败', err)
  }
  return out
}

export function listCacheSet(key: string, data: unknown, at = Date.now()): void {
  const handle = db()
  if (!handle) return
  try {
    handle
      .prepare('INSERT OR REPLACE INTO list_cache (k, v, at) VALUES (?, ?, ?)')
      .run(key, JSON.stringify(data ?? null), at)
    const count = Number(
      (handle.prepare('SELECT COUNT(*) n FROM list_cache').get() as { n?: number })?.n ?? 0
    )
    if (count > MAX_ROWS) {
      handle
        .prepare('DELETE FROM list_cache WHERE k IN (SELECT k FROM list_cache ORDER BY at ASC LIMIT ?)')
        .run(count - MAX_ROWS)
    }
  } catch (err) {
    console.error('[listCache] 写入失败', err)
  }
}

export function listCacheClear(): void {
  const handle = db()
  if (!handle) return
  try {
    handle.exec('DELETE FROM list_cache')
  } catch (err) {
    console.error('[listCache] 清空失败', err)
  }
}

export function listCacheStats(): { rows: number; bytes: number } {
  const handle = db()
  if (!handle) return { rows: 0, bytes: 0 }
  const row = handle
    .prepare('SELECT COUNT(*) n, COALESCE(SUM(LENGTH(v)),0) b FROM list_cache')
    .get() as { n?: number; b?: number }
  return { rows: Number(row?.n ?? 0), bytes: Number(row?.b ?? 0) }
}

/** 界面偏好（海报/列表视图、只看片名之类），跟列表缓存分开放 */
const PREFS_KEY = 'ui-prefs'

export function prefsAll(): Record<string, unknown> {
  const handle = db()
  if (!handle) return {}
  try {
    const row = handle.prepare('SELECT v FROM kv WHERE k = ?').get(PREFS_KEY) as
      | { v?: string }
      | undefined
    return row?.v ? (JSON.parse(row.v) as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function prefsSet(patch: Record<string, unknown>): Record<string, unknown> {
  const handle = db()
  const merged = { ...prefsAll(), ...patch }
  if (!handle) return merged
  try {
    handle
      .prepare('INSERT OR REPLACE INTO kv (k, v, updated) VALUES (?, ?, ?)')
      .run(PREFS_KEY, JSON.stringify(merged), Date.now())
  } catch (err) {
    console.error('[prefs] 写入失败', err)
  }
  return merged
}