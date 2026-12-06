/**
 * 列表页的本地缓存：先把上次的结果铺出来，再让主进程在后台慢慢刷新。
 *
 * 数据放在主进程的 cache.db（`list_cache` 表），不再是 localStorage——
 * 豆瓣、资源库那种几百 KB 的列表很快就能把浏览器 5 MB 配额撑爆，
 * 超了是静默失败，用户只看到一片空列表。
 *
 * 启动时全量拉一次到内存（hydrate），之后读是同步的、写走异步 IPC，
 * 冷启动 / 切页 / 换筛选都能立刻有内容；数据旧了也没关系，请求回来会替换。
 */

const PREFIX = 'tvbox:list:'
const MAX_AGE = 7 * 24 * 60 * 60 * 1000

interface Envelope<T> {
  at: number
  data: T
}

const table = new Map<string, Envelope<unknown>>()
let hydrating: Promise<void> | null = null

function legacyGet<T>(key: string): Envelope<T> | null {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (!raw) return null
    const env = JSON.parse(raw) as Envelope<T>
    if (!env || typeof env.at !== 'number') return null
    return env
  } catch {
    return null
  }
}

/** 把 SQLite 里的缓存灌进内存；localStorage 里还没迁过来的顺手补上 */
function hydrate(): Promise<void> {
  if (hydrating) return hydrating
  hydrating = (async () => {
    try {
      const saved = await window.api.listCache.all()
      for (const [key, entry] of Object.entries(saved ?? {})) {
        if (!entry || typeof entry.at !== 'number') continue
        if (!table.has(key)) table.set(key, { at: entry.at, data: entry.data })
      }
    } catch {
      /* 主进程还没起好就先按空缓存走 */
    }
    // 老的 localStorage 数据搬一次，搬完就把浏览器里的删掉，省空间
    try {
      const keys: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k && k.startsWith(PREFIX)) keys.push(k)
      }
      for (const full of keys) {
        const key = full.slice(PREFIX.length)
        const env = legacyGet<unknown>(key)
        if (env && !table.has(key)) {
          table.set(key, env)
          void window.api.listCache.set(key, env.data, env.at)
        }
        localStorage.removeItem(full)
      }
    } catch {
      /* 忽略 */
    }
  })()
  return hydrating
}

// 模块加载就开始灌，不阻塞首屏
void hydrate()

export function readList<T>(key: string, maxAgeMs = MAX_AGE): T | null {
  const hit = table.get(key) as Envelope<T> | undefined
  if (hit && typeof hit.at === 'number') {
    return Date.now() - hit.at <= maxAgeMs ? hit.data : null
  }
  // 还没灌完时先看老的 localStorage，避免首屏空一下
  const legacy = legacyGet<T>(key)
  if (legacy && Date.now() - legacy.at <= maxAgeMs) return legacy.data
  return null
}

export function writeList<T>(key: string, data: T): void {
  const at = Date.now()
  table.set(key, { at, data })
  void window.api.listCache.set(key, data, at)
}

/** 缓存时间，用来在页面上写「缓存于 …」 */
export function listCachedAt(key: string): number | null {
  const hit = table.get(key)
  return typeof hit?.at === 'number' ? hit.at : null
}

export function clearListCaches(): void {
  table.clear()
  void window.api.listCache.clear()
}