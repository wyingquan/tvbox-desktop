import { headersFor } from './streamResolve'
import { cacheLimitBytes, enforceCacheLimit } from './cacheQuota'
import { kvDb } from './store'

/**
 * 海报 / 封面的二进制缓存，跟 KV 缓存共用同一个 cache.db。
 *
 * 之前的做法是「只存图片地址」，图床一挂或者一改防盗链，海报墙就成片掉字。
 * 现在主进程把图拉下来，二进制直接进 SQLite（`img` 表），界面拿 data URL 显示：
 *   - 不怕热链校验（Referer 在主进程补，doubanio / hdslb / sinaimg 都有规则）
 *   - 断网、源站挂了也能把海报墙铺满
 *   - 二次打开同一页不再打网络请求
 *
 * 表很小一张，按 URL 做主键；超过 MAX_ROWS 行或者总字节超上限时按时间淘汰最旧的。
 */

const TABLE = `
  CREATE TABLE IF NOT EXISTS img (
    u TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    body BLOB NOT NULL,
    at INTEGER NOT NULL
  );
`

const MAX_ROWS = 4000
const MAX_BYTES = 320 * 1024 * 1024
// 图床不像视频 CDN 那样按连接限速，多开几路能明显缩短「一屏海报铺满」的时间。
// 实测 12 路不会把源站打出 429，而 5 路时一张卡 20s 的坏图会白占一个槽。
const MAX_CONCURRENT = 12
const MEMORY_MAX = 300

const mem = new Map<string, string>()
/**
 * 抓失败的地址先记一笔，半小时内不再重试。
 *
 * 实测有的采集站图床是「连得上但永远下不完」，这类图 8 秒超时后返回空，
 * 界面退回直连；问题是下次进同一页它又会重新抓一遍，整屏就被这几张拖住。
 * 负缓存只影响主进程这条链路（直连兜底照旧），半小时后自动重试。
 */
const FAIL_TTL = 30 * 60 * 1000
const failed = new Map<string, number>()
const inflight = new Map<string, Promise<string>>()
let active = 0
const waiting: Array<() => void> = []
let ready = false
let rows = 0
let bytes = 0

function db(): ReturnType<typeof kvDb> {
  const handle = kvDb()
  if (!handle) return null
  if (!ready) {
    try {
      handle.exec(TABLE)
      const stat = handle.prepare('SELECT COUNT(*) n, COALESCE(SUM(LENGTH(body)),0) b FROM img').get() as {
        n?: number
        b?: number
      }
      rows = Number(stat?.n ?? 0)
      bytes = Number(stat?.b ?? 0)
      ready = true
    } catch (err) {
      console.error('[img] 建表失败', err)
      return null
    }
  }
  return handle
}

async function acquire(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active += 1
    return
  }
  await new Promise<void>((resolve) => waiting.push(resolve))
  active += 1
}

function release(): void {
  active -= 1
  const next = waiting.shift()
  if (next) next()
}

function remember(url: string, dataUrl: string): void {
  mem.set(url, dataUrl)
  if (mem.size > MEMORY_MAX) {
    const oldest = mem.keys().next()
    if (!oldest.done) mem.delete(oldest.value)
  }
}

/** 用户在设置里选了上限就以它为准，没选就按内置的 320 MB */
function budgetBytes(): number {
  const limit = cacheLimitBytes()
  return limit > 0 ? limit : MAX_BYTES
}

function recount(): void {
  const handle = db()
  if (!handle) return
  try {
    const stat = handle.prepare('SELECT COUNT(*) n, COALESCE(SUM(LENGTH(body)),0) b FROM img').get() as {
      n?: number
      b?: number
    }
    rows = Number(stat?.n ?? 0)
    bytes = Number(stat?.b ?? 0)
  } catch (err) {
    console.error('[img] 重新统计失败', err)
  }
}

function prune(): void {
  const handle = db()
  if (!handle) return
  if (rows <= MAX_ROWS && bytes <= budgetBytes()) return
  try {
    handle
      .prepare(
        `DELETE FROM img WHERE u IN (
           SELECT u FROM img ORDER BY at ASC LIMIT ?
         )`
      )
      .run(Math.max(200, Math.floor(rows * 0.2)))
    const stat = handle.prepare('SELECT COUNT(*) n, COALESCE(SUM(LENGTH(body)),0) b FROM img').get() as {
      n?: number
      b?: number
    }
    rows = Number(stat?.n ?? 0)
    bytes = Number(stat?.b ?? 0)
  } catch (err) {
    console.error('[img] 清理失败', err)
  }
}

function mimeOf(contentType: string, url: string): string {
  const ct = (contentType || '').split(';')[0].trim().toLowerCase()
  if (ct.startsWith('image/')) return ct
  const ext = /\.([a-z0-9]+)(?:\?|$)/i.exec(url)?.[1]?.toLowerCase() ?? ''
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  return 'image/jpeg'
}

async function download(url: string): Promise<string> {
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    ...(headersFor(url) ?? {})
  }
  // 单张图 8 秒还没下完基本就是坏图：实测同一个图床正常图 1s 内返回，
  // 卡住的那些 20s 也只会拿到半截，白占并发槽还拖着整屏不铺满
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const mime = mimeOf(res.headers.get('content-type') ?? '', url)
  const buf = Buffer.from(await res.arrayBuffer())
  if (!buf.length) throw new Error('空响应')
  if (buf.length > 6 * 1024 * 1024) throw new Error('图片过大')

  const handle = db()
  if (handle) {
    try {
      handle
        .prepare('INSERT OR REPLACE INTO img (u, mime, body, at) VALUES (?, ?, ?, ?)')
        .run(url, mime, buf, Date.now())
      rows += 1
      bytes += buf.length
      if (rows % 64 === 0) prune()
      if (bytes > budgetBytes()) {
        enforceCacheLimit()
        recount()
      }
    } catch (err) {
      console.error('[img] 写入失败', err)
    }
  }

  const dataUrl = `data:${mime};base64,${buf.toString('base64')}`
  remember(url, dataUrl)
  return dataUrl
}

/**
 * 取一张图：内存 → SQLite → 网络。
 * 命中缓存直接返回 data URL；拉取失败返回空串，界面自己退回直连地址。
 */
export async function imageDataUrl(rawUrl: string): Promise<string> {
  const url = (rawUrl ?? '').replace(/#.*$/, '').trim()
  if (!/^https?:\/\//i.test(url)) return ''

  const hit = mem.get(url)
  if (hit) return hit
  const retryAt = failed.get(url)
  if (retryAt && retryAt > Date.now()) return ''
  if (retryAt) failed.delete(url)
  const running = inflight.get(url)
  if (running) return running

  const task = (async (): Promise<string> => {
    const handle = db()
    if (handle) {
      try {
        const row = handle.prepare('SELECT mime, body FROM img WHERE u = ?').get(url) as
          | { mime?: string; body?: Uint8Array }
          | undefined
        if (row?.body && row.body.length) {
          const dataUrl = `data:${row.mime || 'image/jpeg'};base64,${Buffer.from(row.body).toString(
            'base64'
          )}`
          remember(url, dataUrl)
          return dataUrl
        }
      } catch (err) {
        console.error('[img] 读取失败', err)
      }
    }

    await acquire()
    try {
      return await download(url)
    } catch {
      failed.set(url, Date.now() + FAIL_TTL)
      return ''
    } finally {
      release()
    }
  })()

  inflight.set(url, task)
  try {
    return await task
  } finally {
    inflight.delete(url)
  }
}

/** 外部（配额裁剪）动过表之后，让计数重新对齐 */
export function refreshImageStats(): { rows: number; bytes: number } {
  recount()
  return { rows, bytes }
}

/** 缓存占用，设置页 / 调试用 */
export function imageCacheStats(): { rows: number; bytes: number } {
  db()
  return { rows, bytes }
}