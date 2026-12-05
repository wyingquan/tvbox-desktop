import { fetchText } from './http'
import { readStore, writeStore } from './store'

/**
 * 资源库：用一个公开采集站（苹果 CMS v10）的整库接口替代原来的 VeryCD 频道。
 *
 *  - /api.php/provide/vod/?ac=list          分类树（type_id / type_name / type_pid）
 *  - /api.php/provide/vod/?ac=videolist&pg=N&t=<分类>&year=<年份>
 *
 * 该站电影/剧集/综艺/动漫/短剧各分类合计 16 万+ 条，20 条一页；
 * 单个筛选的 total 上限是 5000（站方限制），所以翻页到 250 页为止。
 * 站方对突发请求会直接断连，因此这里请求串行 + 短缓存，失败重试一次。
 */

const API = 'https://cj.lziapi.com/api.php/provide/vod/'
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const PAGE_SIZE = 20
const PAGE_TTL = 10 * 60 * 1000
const CLASS_TTL = 24 * 60 * 60 * 1000
const STORE = 'catalog-cache'

/**
 * 不上架的分类：伦理片这类不放进来；
 * 1/2/3/4/36 是父分类，站方对父分类的聚合是坏的（查 t=1 只回 1 条），
 * 界面上只列叶子分类，避免点进去像「只有一条」。
 */
const BLOCKED_TYPES = new Set([1, 2, 3, 4, 34, 36])

export interface CatalogClass {
  id: number
  name: string
}

export interface CatalogItem {
  id: string
  title: string
  pic?: string
  remarks?: string
  year?: string
  area?: string
  score?: string
  typeName?: string
}

export interface CatalogPage {
  updatedAt: number
  items: CatalogItem[]
  page: number
  total: number
  pageCount: number
  /** 站方把 total 压到 5000，界面上要说明 */
  capped: boolean
  typeId?: number
  year?: string
}

interface RawItem {
  vod_id?: number
  vod_name?: string
  vod_pic?: string
  vod_remarks?: string
  vod_year?: string
  vod_area?: string
  vod_score?: string
  type_name?: string
}

interface RawList {
  page?: number | string
  pagecount?: number | string
  total?: number | string
  list?: RawItem[]
}

interface RawClasses {
  class?: Array<{ type_id?: number; type_name?: string; type_pid?: number }>
}

let pageMemory: Record<string, { at: number; page: CatalogPage }> = {}
let classMemory: { at: number; list: CatalogClass[] } | null = null
let loaded = false
let queue: Promise<unknown> = Promise.resolve()

async function hydrate(): Promise<void> {
  if (loaded) return
  loaded = true
  const saved = await readStore<{
    pages?: Record<string, { at: number; page: CatalogPage }>
    classes?: { at: number; list: CatalogClass[] }
  }>(STORE, {})
  pageMemory = saved.pages ?? {}
  classMemory = saved.classes ?? null
}

/** 串行取数据：站方对并发很敏感，一次只发一个请求 */
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

async function getJson<T>(url: string): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < 2; i++) {
    try {
      const text = await fetchText(url, {
        timeout: 20,
        header: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*' }
      })
      return JSON.parse(text) as T
    } catch (err) {
      lastErr = err
      await new Promise((r) => setTimeout(r, 1200))
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('资源库接口没响应')
}

export async function getCatalogClasses(force = false): Promise<CatalogClass[]> {
  await hydrate()
  if (!force && classMemory && Date.now() - classMemory.at < CLASS_TTL) return classMemory.list
  const raw = await serial(() => getJson<RawClasses>(`${API}?ac=list`))
  const list = (raw.class ?? [])
    .filter((c) => c.type_id && c.type_name && !BLOCKED_TYPES.has(c.type_id))
    .map((c) => ({ id: c.type_id as number, name: c.type_name as string }))
  if (list.length) {
    classMemory = { at: Date.now(), list }
    writeStore(STORE, { pages: pageMemory, classes: classMemory })
  }
  return list
}

export async function getCatalogPage(
  opts: { typeId?: number; year?: string; page?: number; force?: boolean } = {}
): Promise<CatalogPage> {
  await hydrate()
  const page = Math.max(1, Math.min(opts.page ?? 1, 250))
  const year = (opts.year ?? '').trim()
  const typeId = opts.typeId && opts.typeId > 0 ? opts.typeId : undefined
  const key = `${typeId ?? 'all'}|${year || 'all'}|${page}`
  const cached = pageMemory[key]
  if (!opts.force && cached && Date.now() - cached.at < PAGE_TTL) return cached.page

  const qs = new URLSearchParams({ ac: 'videolist', pg: String(page) })
  if (typeId) qs.set('t', String(typeId))
  if (/^\d{4}$/.test(year)) qs.set('year', year)

  const raw = await serial(() => getJson<RawList>(`${API}?${qs.toString()}`))
  const total = Number(raw.total ?? 0) || 0
  const pageCount = Math.max(1, Number(raw.pagecount ?? 0) || Math.ceil(total / PAGE_SIZE) || 1)
  const items = (raw.list ?? [])
    .map((r) => {
      if (!r.vod_name || !r.vod_id) return null
      const item: CatalogItem = {
        id: String(r.vod_id),
        title: r.vod_name,
        pic: r.vod_pic?.replace(/^http:/, 'https:'),
        remarks: r.vod_remarks,
        year: r.vod_year,
        area: r.vod_area,
        score: r.vod_score && r.vod_score !== '0.0' ? r.vod_score : undefined,
        typeName: r.type_name
      }
      return item
    })
    .filter((x): x is CatalogItem => !!x)

  const result: CatalogPage = {
    updatedAt: Date.now(),
    items,
    page,
    total,
    pageCount,
    capped: total === 5000,
    typeId,
    year: year || undefined
  }
  pageMemory[key] = { at: Date.now(), page: result }
  // 只留最近 120 页，避免缓存文件一路涨
  const keys = Object.keys(pageMemory)
  if (keys.length > 120) {
    for (const k of keys.sort((a, b) => pageMemory[a].at - pageMemory[b].at).slice(0, keys.length - 120)) {
      delete pageMemory[k]
    }
  }
  writeStore(STORE, { pages: pageMemory, classes: classMemory ?? undefined })
  return result
}
