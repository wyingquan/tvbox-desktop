import { useEffect, useState } from 'react'
import { normalizeName } from '@shared/text'

/**
 * 「不该出现的片名」集合：看过的 + 拉黑的，所有列表页都用它过滤。
 * 历史在主进程，这里做一层 5 秒的进程内缓存，翻页时不会每次都走一次 IPC。
 */

let cache: { at: number; set: Set<string> } | null = null

export function invalidateWatched(): void {
  cache = null
}

export function useWatchedTitles(): (title: string) => boolean {
  const [set, setSet] = useState<Set<string>>(() => cache?.set ?? new Set())

  useEffect(() => {
    let alive = true
    const run = async (): Promise<void> => {
      if (!cache || Date.now() - cache.at > 5000) {
        try {
          const [snap, blocked] = await Promise.all([
            window.api.library.get(),
            window.api.blocklist.list()
          ])
          const next = new Set<string>()
          for (const group of snap.history) {
            next.add(normalizeName(group.name))
            for (const item of group.items) next.add(normalizeName(item.name))
          }
          for (const item of blocked) next.add(item.key)
          cache = { at: Date.now(), set: next }
        } catch {
          // 历史读不到就当没看过，列表照常显示
        }
      }
      if (alive && cache) setSet(cache.set)
    }
    void run()
    return () => {
      alive = false
    }
  }, [])

  return (title: string): boolean => set.has(normalizeName(title))
}
