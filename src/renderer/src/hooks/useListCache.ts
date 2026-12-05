/**
 * 列表页的本地缓存：先把上次的结果铺出来，再让主进程在后台慢慢刷新。
 *
 * 存在 localStorage 里（key 前缀 tvbox:list:），所以冷启动、切页、换筛选
 * 都能立刻有内容；数据旧了也没关系——请求回来会替换掉，界面上不闪 loading。
 */

const PREFIX = 'tvbox:list:'

interface Envelope<T> {
  at: number
  data: T
}

export function readList<T>(key: string, maxAgeMs = 7 * 24 * 60 * 60 * 1000): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (!raw) return null
    const env = JSON.parse(raw) as Envelope<T>
    if (!env || typeof env.at !== 'number') return null
    if (Date.now() - env.at > maxAgeMs) return null
    return env.data
  } catch {
    return null
  }
}

export function writeList<T>(key: string, data: T): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), data }))
  } catch {
    // 配额满了就少存一条，不影响使用
  }
}

/** 缓存时间，用来在页面上写「缓存于 …」 */
export function listCachedAt(key: string): number | null {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (!raw) return null
    const env = JSON.parse(raw) as Envelope<unknown>
    return typeof env?.at === 'number' ? env.at : null
  } catch {
    return null
  }
}

export function clearListCaches(): void {
  try {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(PREFIX)) keys.push(k)
    }
    for (const k of keys) localStorage.removeItem(k)
  } catch {
    // 忽略
  }
}
