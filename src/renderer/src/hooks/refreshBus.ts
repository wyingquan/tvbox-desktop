import { useEffect, useState } from 'react'

/**
 * 「正在刷新」的全局计数。
 *
 * 列表页进入时会先把缓存立刻铺出来、同时静默再拉一次最新的。缓存铺得太快，
 * 用户会以为页面根本没刷新（"点导航还是老内容"），所以顶栏给一个明确的进行中提示。
 */

let count = 0
const subs = new Set<(n: number) => void>()

function emit(): void {
  for (const fn of subs) fn(count)
}

export function beginRefresh(): void {
  count += 1
  emit()
}

export function endRefresh(): void {
  count = Math.max(0, count - 1)
  emit()
}

export function useRefreshing(): number {
  const [n, setN] = useState(count)
  useEffect(() => {
    subs.add(setN)
    setN(count)
    return () => {
      subs.delete(setN)
    }
  }, [])
  return n
}
