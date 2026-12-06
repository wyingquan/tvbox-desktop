import { kvDb } from './store'

/**
 * 缓存体积上限。
 *
 * 用户可选的档位写在 kv 表里的 `cache-limit` 一行（字节，0 表示不限）。
 * 超了就从最旧的开始扔：先扔图片（海报墙重进页面会重新拉），再扔列表快照；
 * 功能缓存（豆瓣列表、资源库整库这些）不动——那都是重新抓一次要几十秒的东西。
 */

const LIMIT_KEY = 'cache-limit'
export const MB = 1024 * 1024

/** 默认 500 MB；可手工输入或拖动，100 MB 起、2 GB 封顶 */
export const MIN_LIMIT = 100 * MB
export const MAX_LIMIT = 2048 * MB
export const DEFAULT_LIMIT = 500 * MB

export function clampLimit(bytes: number): number {
  if (!Number.isFinite(bytes)) return DEFAULT_LIMIT
  return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.round(bytes)))
}

let cached: number | null = null

/** 同步读，图片写入路径每张图都要问一次，不能走 async */
export function cacheLimitBytes(): number {
  if (cached !== null) return cached
  let value = DEFAULT_LIMIT
  const handle = kvDb()
  if (handle) {
    try {
      const row = handle.prepare('SELECT v FROM kv WHERE k = ?').get(LIMIT_KEY) as
        | { v?: string }
        | undefined
      if (row?.v) {
        const parsed = Number(JSON.parse(row.v))
        if (Number.isFinite(parsed) && parsed > 0) value = clampLimit(parsed)
      }
    } catch (err) {
      console.error('[quota] 读取上限失败', err)
    }
  }
  cached = value
  return value
}

export function setCacheLimit(bytes: number): number {
  const next = clampLimit(bytes)
  cached = next
  const handle = kvDb()
  if (handle) {
    try {
      handle
        .prepare('INSERT OR REPLACE INTO kv (k, v, updated) VALUES (?, ?, ?)')
        .run(LIMIT_KEY, JSON.stringify(next), Date.now())
    } catch (err) {
      console.error('[quota] 写入上限失败', err)
    }
  }
  return next
}

export interface CacheUsage {
  kv: number
  img: number
  list: number
  total: number
  limit: number
}

export function cacheUsage(): CacheUsage {
  const handle = kvDb()
  let kv = 0
  let img = 0
  let list = 0
  if (handle) {
    try {
      const a = handle.prepare('SELECT COALESCE(SUM(LENGTH(v)),0) b FROM kv').get() as { b?: number }
      const b = handle.prepare(`SELECT COALESCE(SUM(LENGTH(body)),0) b FROM img`).get() as {
        b?: number
      }
      const c = handle.prepare('SELECT COALESCE(SUM(LENGTH(v)),0) b FROM list_cache').get() as {
        b?: number
      }
      kv = Number(a?.b ?? 0)
      img = Number(b?.b ?? 0)
      list = Number(c?.b ?? 0)
    } catch (err) {
      console.error('[quota] 统计占用失败', err)
    }
  }
  return { kv, img, list, total: kv + img + list, limit: cacheLimitBytes() }
}

export interface EnforceResult {
  evictedImages: number
  evictedSnapshots: number
  freed: number
}

/**
 * 按上限裁一次。返回删了多少，调用方负责让图片缓存重新统计自己的计数。
 */
export function enforceCacheLimit(): EnforceResult {
  const limit = cacheLimitBytes()
  const result: EnforceResult = { evictedImages: 0, evictedSnapshots: 0, freed: 0 }
  if (!limit) return result
  const handle = kvDb()
  if (!handle) return result

  const usage = cacheUsage()
  if (!limit || usage.total <= limit) return result

  const sumImg = (): number => {
    const r = handle.prepare('SELECT COALESCE(SUM(LENGTH(body)),0) b FROM img').get() as {
      b?: number
    }
    return Number(r?.b ?? 0)
  }
  const sumList = (): number => {
    const r = handle.prepare('SELECT COALESCE(SUM(LENGTH(v)),0) b FROM list_cache').get() as {
      b?: number
    }
    return Number(r?.b ?? 0)
  }

  // 先扔最旧的图，一次 60 张，够用就停
  let imgBytes = usage.img
  let listBytes = usage.list
  let total = usage.total
  try {
    while (total > limit && imgBytes > 0) {
      const rows = handle
        .prepare('SELECT u, LENGTH(body) b FROM img ORDER BY at ASC LIMIT 60')
        .all() as Array<{ u: string; b: number }>
      if (!rows.length) break
      const del = handle.prepare('DELETE FROM img WHERE u = ?')
      handle.exec('BEGIN')
      for (const row of rows) {
        del.run(row.u)
        result.evictedImages += 1
        result.freed += Number(row.b ?? 0)
      }
      handle.exec('COMMIT')
      const now = sumImg()
      total -= imgBytes - now
      imgBytes = now
      if (!rows.length) break
    }

    // 图扔完了还超，就轮到列表快照（最旧的整条删）
    while (total > limit && listBytes > 0) {
      const rows = handle.prepare('SELECT k, LENGTH(v) b FROM list_cache ORDER BY at ASC LIMIT 40').all() as Array<{
        k: string
        b: number
      }>
      if (!rows.length) break
      const del = handle.prepare('DELETE FROM list_cache WHERE k = ?')
      handle.exec('BEGIN')
      for (const row of rows) {
        del.run(row.k)
        result.evictedSnapshots += 1
        result.freed += Number(row.b ?? 0)
      }
      handle.exec('COMMIT')
      const now = sumList()
      total -= listBytes - now
      listBytes = now
    }

    handle.exec('PRAGMA wal_checkpoint(PASSIVE)')
  } catch (err) {
    try {
      handle.exec('ROLLBACK')
    } catch {
      /* 没开事务 */
    }
    console.error('[quota] 裁剪失败', err)
  }
  return result
}