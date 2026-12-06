import type { MatureAutoItem, MatureAutoResult } from '@shared/types'
import { fetchSubjectsByTags } from './douban'
import { readStore, writeStore } from './store'

/**
 * 成人空间「扩展片单」：不再靠手工写，而是按豆瓣的题材标签自动铺开。
 *
 * 一个分类对应一个豆瓣标签（情欲→情色、心理→惊悚、社会→社会、邪典→cult），
 * 每类取若干页按评分排序，一次大概几百条；条目的简介交给豆瓣的导演 / 主演信息，
 * 点卡片仍然按片名去本站 9 个片源搜播放地址。
 *
 * 结果缓存 12 小时；豆瓣对突发请求敏感，所以整轮串行跑（服务内部已带节流）。
 */

const STORE = 'mature-auto-cache'
const TTL = 12 * 60 * 60 * 1000
const PAGES = 3
/** 两次请求之间歇一下：豆瓣连着抽十几次就会开始回空数组 */
const GAP = 1500
const PAGE_SIZE = 20

export const MATURE_TAGS: Array<{ key: string; tag: string }> = [
  { key: '情欲', tag: '情色' },
  { key: '犯罪', tag: '犯罪' },
  { key: '心理', tag: '惊悚' },
  { key: '社会', tag: '社会' },
  // 豆瓣没有可用的 cult 标签（实测返回空），邪典这一类用「恐怖」兜住
  { key: '邪典', tag: '恐怖' }
]

let memory: { at: number; result: MatureAutoResult } | null = null
let loaded = false
let building: Promise<MatureAutoResult> | null = null

async function hydrate(): Promise<void> {
  if (loaded) return
  loaded = true
  const saved = await readStore<{ at?: number; result?: MatureAutoResult }>(STORE, {})
  if (saved.result) memory = { at: saved.at ?? 0, result: saved.result }
}

async function build(): Promise<MatureAutoResult> {
  const seen = new Set<string>()
  const items: MatureAutoItem[] = []

  for (const { key, tag } of MATURE_TAGS) {
    for (let page = 0; page < PAGES; page += 1) {
      try {
        await new Promise((resolve) => setTimeout(resolve, GAP))
        let list = await fetchSubjectsByTags([tag, '电影'], page * PAGE_SIZE, PAGE_SIZE)
        if (!list.length) {
          // 空页多半是限流，缓一口气再试一次；还是空就换下一个分类
          await new Promise((resolve) => setTimeout(resolve, 3000))
          list = await fetchSubjectsByTags([tag, '电影'], page * PAGE_SIZE, PAGE_SIZE)
          if (!list.length) break
        }
        for (const item of list) {
          // 同一部片可能同时挂「犯罪」和「cult」，只留第一次出现的那条
          if (!item.title || seen.has(item.title)) continue
          seen.add(item.title)
          items.push({
            id: item.id,
            name: item.title,
            rate: item.rate,
            cover: item.cover,
            meta: item.meta,
            url: item.url ?? `https://movie.douban.com/subject/${item.id}/`,
            category: key
          })
        }
      } catch {
        // 某一页失败就跳过，其余分类继续
      }
    }
  }

  const result: MatureAutoResult = { updatedAt: Date.now(), items }
  memory = { at: Date.now(), result }
  writeStore(STORE, memory)
  return result
}

export async function getMatureAuto(force = false): Promise<MatureAutoResult> {
  await hydrate()
  if (!force && memory && Date.now() - memory.at < TTL) return memory.result
  if (building) return building
  building = build().finally(() => {
    building = null
  })
  return building
}
