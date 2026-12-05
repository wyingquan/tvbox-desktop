import { request } from './http'

/**
 * 图片内联缓存。
 *
 * 豆瓣的图床对 Referer 有要求：从 Electron 渲染进程直接 <img src> 过去会拿到 418，
 * 所以封面必须在主进程里带 Referer 抓下来，转成 data URL 再交给界面。
 * 这里只做进程内的 LRU（240 张），不落盘——落盘交给各页自己的缓存，
 * 否则同一批封面会在两个文件里各存一份，白白占十几兆。
 */

const MAX = 240
const PARALLEL = 5

let table: Record<string, string> | null = null
let order: string[] = []
let active = 0
const waiting: Array<() => void> = []

async function load(): Promise<void> {
  if (table) return
  table = {}
  order = []
}

function acquire(): Promise<void> {
  if (active < PARALLEL) {
    active += 1
    return Promise.resolve()
  }
  return new Promise((resolve) => waiting.push(resolve))
}

function release(): void {
  const next = waiting.shift()
  if (next) next()
  else active -= 1
}

function remember(url: string, dataUrl: string): void {
  if (!table) return
  table[url] = dataUrl
  order = order.filter((u) => u !== url)
  order.push(url)
  while (order.length > MAX) {
    const drop = order.shift()
    if (drop) delete table[drop]
  }
}

/** 取一张图的内联版本；抓不到就返回 undefined，界面退化成首字占位 */
export async function inlineImage(url: string, referer: string): Promise<string | undefined> {
  if (!url) return undefined
  await load()
  const hit = table?.[url]
  if (hit) return hit

  await acquire()
  try {
    const res = await request(url, {
      timeout: 12,
      header: { Referer: referer, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' }
    })
    if (!res.buffer.length || res.buffer.length > 900 * 1024) return undefined
    const type = res.headers['content-type']?.split(';')[0] ?? 'image/jpeg'
    if (!type.startsWith('image/')) return undefined
    const dataUrl = `data:${type};base64,${res.buffer.toString('base64')}`
    remember(url, dataUrl)
    return dataUrl
  } catch {
    return undefined
  } finally {
    release()
  }
}

/** 批量补齐封面，就地改传入的 items（调用方负责推更新） */
export async function inlineCovers<T extends { cover?: string }>(
  items: T[],
  referer: string,
  pick: (item: T) => string | undefined,
  apply: (item: T, dataUrl: string) => void
): Promise<boolean> {
  await load()
  let changed = false
  await Promise.all(
    items.map(async (item) => {
      if (item.cover?.startsWith('data:')) return
      const src = pick(item)
      if (!src || src.startsWith('data:')) return
      const dataUrl = await inlineImage(src, referer)
      if (!dataUrl) return
      apply(item, dataUrl)
      changed = true
    })
  )
  return changed
}