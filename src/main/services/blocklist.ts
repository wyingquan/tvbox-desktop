import type { BlockItem } from '@shared/types'
import { normalizeName } from '@shared/text'
import { readStore, writeStore } from './store'

/**
 * 黑名单：详情页点「不喜欢」就把片名丢进来。
 *
 * 只记「归一化片名」，不记站点 —— 同一部剧在九个采集源上都有，
 * 按站点记的话换个源它又冒出来了。界面上的各列表都按这个 key 过滤。
 */

const STORE = 'blocklist'

export async function listBlocked(): Promise<BlockItem[]> {
  const list = await readStore<BlockItem[]>(STORE, [])
  if (!Array.isArray(list)) return []
  return [...list].sort((a, b) => b.at - a.at)
}

export async function addBlocked(input: { name?: string; pic?: string }): Promise<BlockItem[]> {
  const name = (input.name ?? '').trim()
  if (!name) return listBlocked()
  const key = normalizeName(name)
  const list = await listBlocked()
  const rest = list.filter((item) => item.key !== key)
  rest.unshift({ key, name, pic: input.pic, at: Date.now() })
  writeStore(STORE, rest)
  return rest
}

export async function removeBlocked(key: string): Promise<BlockItem[]> {
  const list = (await listBlocked()).filter((item) => item.key !== key)
  writeStore(STORE, list)
  return list
}

export async function clearBlocked(): Promise<void> {
  writeStore(STORE, [])
}
