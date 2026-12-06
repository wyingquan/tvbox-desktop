/**
 * 界面偏好（海报/列表视图、只看标题…）。
 *
 * 以前散在 localStorage 里：换机器、清站点数据就丢，而且和主进程的缓存两套。
 * 现在统一进 cache.db 的 `kv` 表（key = `ui-prefs`），启动时一次拉回内存。
 *
 * 读是同步的（先给默认值，hydrate 完再纠偏），写走异步 IPC。
 */

const LEGACY_KEYS = ['tvbox:nostalgia-view', 'tvbox.browseTitleOnly']

const table = new Map<string, unknown>()
let hydrating: Promise<void> | null = null

export function hydratePrefs(): Promise<void> {
  if (hydrating) return hydrating
  hydrating = (async () => {
    try {
      const saved = await window.api.prefs.all()
      for (const [k, v] of Object.entries(saved ?? {})) table.set(k, v)
    } catch {
      /* 拿不到就用默认值 */
    }
    // 老的 localStorage 偏好搬一次
    try {
      for (const key of LEGACY_KEYS) {
        const legacy = localStorage.getItem(key)
        if (legacy === null) continue
        const value = key === 'tvbox.browseTitleOnly' ? legacy === '1' : legacy
        if (!table.has(key)) {
          table.set(key, value)
          void window.api.prefs.set({ [key]: value })
        }
        localStorage.removeItem(key)
      }
    } catch {
      /* 忽略 */
    }
  })()
  return hydrating
}

void hydratePrefs()

export function readPref<T>(key: string, fallback: T): T {
  if (table.has(key)) return table.get(key) as T
  return fallback
}

export function writePref(key: string, value: unknown): void {
  table.set(key, value)
  void window.api.prefs.set({ [key]: value })
}