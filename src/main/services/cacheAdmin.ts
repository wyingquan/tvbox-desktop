import { app, shell } from 'electron'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { cacheUsage, enforceCacheLimit, setCacheLimit } from './cacheQuota'
import { refreshImageStats } from './imageStore'
import { kvDb } from './store'

/**
 * 设置页的「缓存数据」面板：把 cache.db 里的三个部分列出来，能一块块清。
 *
 * - kv：一功能一条的功能缓存（豆瓣列表、资源库整库、演员、榜单…）加上 ui-prefs
 * - img：海报 / 封面二进制
 * - list_cache：各列表页的快照
 */

export interface CacheRow {
  scope: 'kv' | 'img' | 'list_cache'
  key: string
  bytes: number
  at: number
}

export interface CacheOverview {
  dbPath: string
  dbBytes: number
  rows: CacheRow[]
  total: { rows: number; bytes: number }
  /** 体积上限（字节，0 = 不限）与三项占用 */
  limit: number
  usage: { kv: number; img: number; list: number; total: number }
}

function db(): ReturnType<typeof kvDb> {
  return kvDb()
}

export function cacheOverview(): CacheOverview {
  const handle = db()
  const dbPath = join(app.getPath('userData'), 'cache.db')
  const rows: CacheRow[] = []
  let dbBytes = 0
  try {
    dbBytes = statSync(dbPath).size
  } catch {
    dbBytes = 0
  }
  if (handle) {
    try {
      const kv = handle
        .prepare('SELECT k, LENGTH(v) b, updated at FROM kv ORDER BY LENGTH(v) DESC')
        .all() as Array<{ k: string; b: number; at: number }>
      for (const r of kv) rows.push({ scope: 'kv', key: r.k, bytes: Number(r.b ?? 0), at: Number(r.at ?? 0) })

      const img = handle
        .prepare(
          `SELECT COUNT(*) n, COALESCE(SUM(LENGTH(body)),0) b, COALESCE(MAX(at),0) at FROM img`
        )
        .get() as { n?: number; b?: number; at?: number }
      if (Number(img?.n ?? 0) > 0) {
        rows.push({
          scope: 'img',
          key: `图片缓存（${Number(img?.n ?? 0)} 张）`,
          bytes: Number(img?.b ?? 0),
          at: Number(img?.at ?? 0)
        })
      }

      const list = handle
        .prepare(
          `SELECT COUNT(*) n, COALESCE(SUM(LENGTH(v)),0) b, COALESCE(MAX(at),0) at FROM list_cache`
        )
        .get() as { n?: number; b?: number; at?: number }
      if (Number(list?.n ?? 0) > 0) {
        rows.push({
          scope: 'list_cache',
          key: `列表快照（${Number(list?.n ?? 0)} 条）`,
          bytes: Number(list?.b ?? 0),
          at: Number(list?.at ?? 0)
        })
      }
    } catch (err) {
      console.error('[cache] 读取概览失败', err)
    }
  }
  const total = rows.reduce(
    (acc, r) => ({ rows: acc.rows + 1, bytes: acc.bytes + r.bytes }),
    { rows: 0, bytes: 0 }
  )
  const usage = cacheUsage()
  return {
    dbPath,
    dbBytes,
    rows,
    total,
    limit: usage.limit,
    usage: { kv: usage.kv, img: usage.img, list: usage.list, total: usage.total }
  }
}

/** 清一条：kv 按 key 删，img / list_cache 整表清 */
export function cacheClear(scope: CacheRow['scope'], key: string): CacheOverview {
  const handle = db()
  if (handle) {
    try {
      if (scope === 'kv') handle.prepare('DELETE FROM kv WHERE k = ?').run(key)
      else if (scope === 'img') handle.exec('DELETE FROM img')
      else if (scope === 'list_cache') handle.exec('DELETE FROM list_cache')
      handle.exec('PRAGMA wal_checkpoint(PASSIVE)')
    } catch (err) {
      console.error(`[cache] 清理 ${scope}/${key} 失败`, err)
    }
  }
  return cacheOverview()
}

/** 全部清掉（站点配置、收藏、历史不在缓存里，不会被误删） */
export function cacheClearAll(): CacheOverview {
  const handle = db()
  if (handle) {
    try {
      handle.exec('DELETE FROM img')
      handle.exec('DELETE FROM list_cache')
      // kv 里只留真正的配置，不把用户设置当缓存清掉
      const keep = ['settings', 'sites', 'sources', 'presets', 'favorites', 'history', 'blocklist', 'ui-prefs']
      const placeholders = keep.map(() => '?').join(',')
      handle.prepare(`DELETE FROM kv WHERE k NOT IN (${placeholders})`).run(...keep)
      handle.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch (err) {
      console.error('[cache] 全量清理失败', err)
    }
  }
  return cacheOverview()
}

/** 在 Finder 里定位 cache.db */
export function cacheReveal(): void {
  shell.showItemInFolder(join(app.getPath('userData'), 'cache.db'))
}

/** 设置上限：存下来并立刻按新上限裁一次 */
export function cacheSetLimit(bytes: number): CacheOverview {
  setCacheLimit(bytes)
  enforceCacheLimit()
  refreshImageStats()
  return cacheOverview()
}

/** 立即整理：只清最旧的图片 / 列表快照，不动功能缓存 */
export function cacheEnforce(): CacheOverview {
  enforceCacheLimit()
  refreshImageStats()
  return cacheOverview()
}
