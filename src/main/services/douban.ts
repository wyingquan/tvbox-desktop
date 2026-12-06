import type { DoubanItem, DoubanPage } from '@shared/types'
import { fetchText } from './http'
import { inlineCovers } from './imgcache'
import { readStore, writeStore } from './store'

/**
 * 豆瓣电影：分类口径直接用豆瓣自己的那几层筛选。
 *
 * - 类型：电影 / 电视剧（对应豆瓣的「选电影 / 选剧集」）
 * - 标签：豆瓣 search_tags 给的那 8 个（热门 / 最新 / 豆瓣高分 / 冷门佳片 / 华语 / 欧美 / 韩国 / 日本）
 * - 题材、年代：豆瓣的 tag 组合写法，实测 tags=电影,剧情,2024 这种组合是能用的
 *
 * 两个注意点：
 * 1. 不带 bid cookie 时豆瓣经常回空数组（它把这个行为当限流手段），所以固定带一个随机 bid，
 *    并且两次请求之间留出间隔；还是空就换 bid 重试一次。
 * 2. 图床校验 Referer，封面统一走 imgcache 转成 data URL。
 */

const TTL = 30 * 60 * 1000
const STALE = 12 * 60 * 60 * 1000
const PAGE_SIZE = 20
const GAP = 800
const REFERER = 'https://movie.douban.com/explore'
const CACHE_STORE = 'douban-cache'
const TAG_STORE = 'douban-tags'

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface DoubanQuery {
  type: 'movie' | 'tv'
  tag: string
  genre: string
  year: string
  page: number
}

/** 豆瓣没有给总数的接口，题材表按它自己的题材标签来 */
export const DOUBAN_GENRES: Record<'movie' | 'tv', string[]> = {
  movie: [
    '剧情',
    '喜剧',
    '爱情',
    '动作',
    '科幻',
    '动画',
    '悬疑',
    '惊悚',
    '恐怖',
    '犯罪',
    '纪录片',
    '传记',
    '历史',
    '战争',
    '奇幻',
    '冒险',
    '家庭',
    '古装',
    '音乐',
    '运动'
  ],
  tv: [
    '剧情',
    '喜剧',
    '爱情',
    '科幻',
    '悬疑',
    '武侠',
    '古装',
    '家庭',
    '犯罪',
    '历史',
    '战争',
    '奇幻',
    '冒险',
    '恐怖',
    '传记',
    '动画'
  ]
}

const FALLBACK_TAGS: Record<'movie' | 'tv', string[]> = {
  movie: ['热门', '最新', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本'],
  tv: ['热门', '最新', '豆瓣高分', '国产剧', '美剧', '日剧', '韩剧', '纪录片', '日本动画']
}

let bid = randomBid()
let lastAt = 0
let onUpdate: ((page: DoubanPage) => void) | null = null

let memory: Record<string, { at: number; page: DoubanPage }> | null = null
let diskReady = false
let inflight = new Map<string, Promise<DoubanPage>>()

export function onDoubanDataUpdate(cb: (page: DoubanPage) => void): void {
  onUpdate = cb
}

export function clearDoubanCache(): void {
  memory = {}
  writeStore(CACHE_STORE, {})
}

function randomBid(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let out = ''
  for (let i = 0; i < 11; i += 1) out += chars[Math.floor(Math.random() * chars.length)]
  return out
}

function keyOf(q: DoubanQuery): string {
  return [q.type, q.tag, q.genre, q.year, q.page].join('|')
}

async function hydrate(): Promise<void> {
  if (diskReady) return
  diskReady = true
  const saved = await readStore<{ entries?: Record<string, { at: number; page: DoubanPage }> }>(
    CACHE_STORE,
    {}
  )
  memory = saved.entries ?? {}
}

function persist(): void {
  if (!memory) return
  const keys = Object.keys(memory).sort((a, b) => memory![b].at - memory![a].at)
  const trimmed: typeof memory = {}
  for (const k of keys.slice(0, 12)) trimmed[k] = memory[k]
  memory = trimmed
  writeStore(CACHE_STORE, { entries: memory })
}

async function throttle(): Promise<void> {
  const wait = GAP - (Date.now() - lastAt)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  lastAt = Date.now()
}

interface RawSubject {
  id?: string | number
  title?: string
  rate?: string
  cover?: string
  url?: string
  directors?: string[]
  casts?: string[]
  year?: string
}

function normalize(raw: RawSubject): DoubanItem {
  const directors = (raw.directors ?? []).filter(Boolean).slice(0, 2)
  const casts = (raw.casts ?? []).filter(Boolean).slice(0, 2)
  const meta = [directors.length ? `导演 ${directors.join('/')}` : '', casts.join(' / ')]
    .filter(Boolean)
    .join(' · ')
    .trim()
  return {
    id: String(raw.id ?? raw.title ?? Math.random()),
    title: String(raw.title ?? '').trim(),
    rate: raw.rate ? String(raw.rate) : undefined,
    cover: raw.cover ? String(raw.cover).replace(/^http:/, 'https:') : undefined,
    meta: meta || undefined,
    url: raw.url ? String(raw.url).replace(/^http:/, 'https:') : 'https://movie.douban.com/'
  }
}

function tagsFor(q: DoubanQuery): string[] {
  const tags = [q.type === 'tv' ? '电视剧' : '电影']
  if (q.tag && q.tag !== '热门') tags.push(q.tag)
  if (q.genre && q.genre !== '全部') tags.push(q.genre)
  if (q.year && q.year !== '全部') tags.push(q.year)
  return tags
}

async function requestList(url: string): Promise<RawSubject[]> {
  const text = await fetchText(url, {
    timeout: 15,
    header: {
      Referer: REFERER,
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Cookie: `bid=${bid}`,
      'User-Agent': UA
    }
  })
  const payload = JSON.parse(text) as { data?: RawSubject[]; subjects?: RawSubject[] }
  return payload.data ?? payload.subjects ?? []
}

async function fetchPage(q: DoubanQuery): Promise<{ items: DoubanItem[]; tags: string[] }> {
  const tags = tagsFor(q)
  const start = (Math.max(1, q.page) - 1) * PAGE_SIZE
  // 「热门」且没加题材/年代时，用豆瓣首页那张热门榜，比 explore 的综合排序更像“正在热”
  const useHotBoard = tags.length === 1
  const url = useHotBoard
    ? 'https://movie.douban.com/j/search_subjects?type=' +
      q.type +
      `&tag=${encodeURIComponent('热门')}&sort=recommend&page_limit=${PAGE_SIZE}&page_start=${start}`
    : 'https://movie.douban.com/j/new_search_subjects?sort=S&range=0,10&tags=' +
      encodeURIComponent(tags.join(',')) +
      `&start=${start}`

  await throttle()
  let list = await requestList(url)
  if (!list.length) {
    // 豆瓣的“空数组”多半是限流，换一个 bid 再试一次
    bid = randomBid()
    await new Promise((r) => setTimeout(r, 1400))
    await throttle()
    list = await requestList(url)
  }

  const items = list
    .map(normalize)
    .filter((item) => item.title)
    .slice(0, PAGE_SIZE)
  return { items, tags: await loadTags(q.type) }
}

async function loadTags(type: 'movie' | 'tv'): Promise<string[]> {
  const saved = await readStore<{ at: number; movie?: string[]; tv?: string[] }>(TAG_STORE, { at: 0 })
  const fresh = Date.now() - saved.at < 24 * 60 * 60 * 1000
  const cached = type === 'tv' ? saved.tv : saved.movie
  if (fresh && cached?.length) return cached

  try {
    await throttle()
    const text = await fetchText(
      `https://movie.douban.com/j/search_tags?type=${type}&source=index`,
      {
        timeout: 12,
        header: {
          Referer: 'https://movie.douban.com/',
          Accept: 'application/json',
          Cookie: `bid=${bid}`,
          'User-Agent': UA
        }
      }
    )
    const parsed = JSON.parse(text) as { tags?: string[] }
    const tags = (parsed.tags ?? []).filter(Boolean)
    if (tags.length) {
      writeStore(TAG_STORE, {
        at: Date.now(),
        movie: type === 'movie' ? tags : saved.movie,
        tv: type === 'tv' ? tags : saved.tv
      })
      return tags
    }
  } catch {
    // 取不到就用兜底表
  }
  return FALLBACK_TAGS[type]
}

async function fillCovers(page: DoubanPage): Promise<void> {
  const changed = await inlineCovers(
    page.items,
    'https://movie.douban.com/',
    (item) => item.cover,
    (item, dataUrl) => {
      item.cover = dataUrl
    }
  )
  if (!changed) return
  const entry = memory?.[keyOf(page)]
  if (entry) {
    entry.page = { ...page, updatedAt: Date.now() }
    persist()
  }
  onUpdate?.(page)
}

/**
 * 按一组豆瓣标签取列表（多标签是与关系），给「成人空间」这类按题材聚合的专题用。
 * 和主流程共用 bid、节流与限流重试，避免两处各写一套被豆瓣当成爬虫。
 */
export async function fetchSubjectsByTags(
  tags: string[],
  start = 0,
  limit = PAGE_SIZE
): Promise<DoubanItem[]> {
  const url =
    'https://movie.douban.com/j/new_search_subjects?sort=S&range=0,10&tags=' +
    encodeURIComponent(tags.join(',')) +
    `&start=${start}`
  await throttle()
  let list = await requestList(url)
  if (!list.length) {
    bid = randomBid()
    await new Promise((r) => setTimeout(r, 1400))
    await throttle()
    list = await requestList(url)
  }
  return list
    .map(normalize)
    .filter((item) => item.title)
    .slice(0, limit)
}

export async function getDoubanPage(query: DoubanQuery, force = false): Promise<DoubanPage> {
  await hydrate()
  const key = keyOf(query)
  const hit = memory?.[key]

  if (!force && hit) {
    if (Date.now() - hit.at >= TTL) void getDoubanPage(query, true).catch(() => undefined)
    return hit.page
  }

  const running = inflight.get(key)
  if (running) return running

  const task = fetchPage(query)
    .then(({ items, tags }) => {
      const page: DoubanPage = {
        updatedAt: Date.now(),
        type: query.type,
        tag: query.tag,
        genre: query.genre,
        year: query.year,
        page: query.page,
        items,
        hasMore: items.length >= PAGE_SIZE,
        tags
      }
      if (!memory) memory = {}
      memory[key] = { at: Date.now(), page }
      persist()
      // 首屏先给标题和评分，封面后台补齐再推一版
      void fillCovers(page)
      return page
    })
    .catch((err: Error) => {
      if (hit && Date.now() - hit.at < STALE) return hit.page
      throw err
    })
    .finally(() => {
      inflight.delete(key)
    })

  inflight.set(key, task)
  return task
}