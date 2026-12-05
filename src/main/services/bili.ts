import type { BiliItem, BiliPage } from '@shared/types'
import { fetchText } from './http'
import { readStore, writeStore } from './store'

/**
 * B站导航：不登录也能拿的公开接口。
 *  - 稿件榜  /x/web-interface/ranking/v2?rid=…&type=all（全站/动画/游戏/知识，只有榜单几十条）
 *  - 番剧库  /pgc/season/index/result?season_type=…&page=…&order=…（电影 6800+、番剧 4200+、纪录片 3800+，可翻页）
 *  - 番剧榜  /pgc/web/rank/list?day=3&season_type=…（备用的榜单视图）
 * 这些接口都要求带 Referer，不带会被 412。
 */

const TTL = 30 * 60 * 1000
const CACHE_STORE = 'bili-cache'
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

type ZoneKind = 'ugc' | 'pgcIndex'

export type BiliZone = { key: string; label: string; kind: ZoneKind; id: number }

export const BILI_ZONES: BiliZone[] = [
  { key: 'movie', label: '电影', kind: 'pgcIndex', id: 2 },
  { key: 'tv', label: '电视剧', kind: 'pgcIndex', id: 5 },
  { key: 'bangumi', label: '番剧', kind: 'pgcIndex', id: 1 },
  { key: 'guochuang', label: '国创', kind: 'pgcIndex', id: 4 },
  { key: 'doc', label: '纪录片', kind: 'pgcIndex', id: 3 },
  { key: 'variety', label: '综艺', kind: 'pgcIndex', id: 7 },
  { key: 'hot', label: '全站热门', kind: 'ugc', id: 0 },
  { key: 'animation', label: '动画区', kind: 'ugc', id: 1 },
  { key: 'game', label: '游戏区', kind: 'ugc', id: 4 },
  { key: 'knowledge', label: '知识区', kind: 'ugc', id: 36 }
]

/** order：1 最新上线 / 2 最多播放 / 3 追剧最多 / 4 评分最高 */
export const BILI_ORDERS: Array<[number, string]> = [
  [3, '追剧最多'],
  [2, '最多播放'],
  [4, '评分最高'],
  [1, '最新上线']
]

const PAGE_SIZE = 24
const MAX_PAGE = 200

let memory: Record<string, { at: number; page: BiliPage }> | null = null
let diskReady = false
const inflight = new Map<string, Promise<BiliPage>>()

async function hydrate(): Promise<void> {
  if (diskReady) return
  diskReady = true
  const saved = await readStore<{ entries?: Record<string, { at: number; page: BiliPage }> }>(
    CACHE_STORE,
    {}
  )
  memory = saved.entries ?? {}
}

function persist(): void {
  if (!memory) return
  writeStore(CACHE_STORE, { entries: memory })
}

export function clearBiliCache(): void {
  memory = {}
  writeStore(CACHE_STORE, {})
}

const headers = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9'
}

function httpsSafe(url?: string): string | undefined {
  if (!url) return undefined
  return url.startsWith('//') ? `https:${url}` : url.replace(/^http:/, 'https:')
}

function views(n?: number): string | undefined {
  if (!n && n !== 0) return undefined
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)} 亿播放`
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万播放`
  return `${n} 播放`
}

interface UgcRaw {
  bvid?: string
  aid?: number
  title?: string
  pic?: string
  tname?: string
  duration?: number
  owner?: { name?: string }
  stat?: { view?: number }
}

interface PgcRaw {
  season_id?: number
  season_type?: number
  title?: string
  cover?: string
  link?: string
  score?: string
  order?: string
  index_show?: string
  is_finish?: number
  badge?: string
}

function mapUgc(raw: UgcRaw): BiliItem | null {
  const id = raw.bvid ?? (raw.aid ? String(raw.aid) : '')
  if (!id || !raw.title) return null
  const mins = raw.duration
    ? `${Math.floor(raw.duration / 60)}:${String(raw.duration % 60).padStart(2, '0')}`
    : undefined
  return {
    id,
    title: raw.title,
    cover: httpsSafe(raw.pic),
    badge: raw.tname,
    meta: [raw.owner?.name, views(raw.stat?.view), mins].filter(Boolean).join(' · '),
    url: `https://www.bilibili.com/video/${id}`
  }
}

function mapPgc(raw: PgcRaw): BiliItem | null {
  if (!raw.title) return null
  const id = raw.season_id ? String(raw.season_id) : raw.title
  const score = raw.score && raw.score !== '-' ? raw.score : undefined
  return {
    id,
    title: raw.title,
    cover: httpsSafe(raw.cover),
    badge: score ? `${score} 分` : raw.badge,
    meta: [raw.order, raw.index_show].filter(Boolean).join(' · '),
    url:
      raw.link ??
      (raw.season_id
        ? `https://www.bilibili.com/bangumi/play/ss${raw.season_id}`
        : 'https://www.bilibili.com/')
  }
}

async function fetchUgc(zone: BiliZone): Promise<BiliItem[]> {
  const url = `https://api.bilibili.com/x/web-interface/ranking/v2?rid=${zone.id}&type=all`
  const text = await fetchText(url, { timeout: 15, header: headers })
  const payload = JSON.parse(text) as { code?: number; message?: string; data?: { list?: UgcRaw[] } }
  if (payload.code !== 0) throw new Error(`B站接口返回 ${payload.code}：${payload.message ?? ''}`)
  return (payload.data?.list ?? []).map(mapUgc).filter((x): x is BiliItem => !!x)
}

async function fetchPgcIndex(
  zone: BiliZone,
  page: number,
  order: number
): Promise<{ items: BiliItem[]; total: number; hasNext: boolean }> {
  const url =
    'https://api.bilibili.com/pgc/season/index/result?st=1' +
    `&order=${order}&season_version=-1&spoken_language_type=-1&area=-1&is_finish=-1` +
    `&copyright=-1&season_status=-1&season_month=-1&year=-1&style_id=-1&sort=0` +
    `&page=${page}&season_type=${zone.id}&pagesize=${PAGE_SIZE}&type=1`
  const text = await fetchText(url, { timeout: 20, header: headers })
  const payload = JSON.parse(text) as {
    code?: number
    message?: string
    data?: { list?: PgcRaw[]; total?: number; has_next?: number; num?: number }
  }
  if (payload.code !== 0) throw new Error(`B站接口返回 ${payload.code}：${payload.message ?? ''}`)
  const list = payload.data?.list ?? []
  const total = payload.data?.total ?? list.length
  return {
    items: list.map(mapPgc).filter((x): x is BiliItem => !!x),
    total,
    hasNext: payload.data?.has_next === 1
  }
}

export interface BiliOptions {
  page?: number
  order?: number
  force?: boolean
}

export async function getBiliPage(zoneKey: string, opts: BiliOptions = {}): Promise<BiliPage> {
  await hydrate()
  const zone = BILI_ZONES.find((z) => z.key === zoneKey) ?? BILI_ZONES[0]
  const order = zone.kind === 'pgcIndex' ? opts.order ?? 3 : 0
  const page = zone.kind === 'pgcIndex' ? Math.min(Math.max(opts.page ?? 1, 1), MAX_PAGE) : 1
  const key = `${zone.key}|${order}|${page}`
  const cached = memory?.[key]
  if (!opts.force && cached && Date.now() - cached.at < TTL) return cached.page

  const running = inflight.get(key)
  if (running) return running

  const job = (async (): Promise<BiliPage> => {
    try {
      let result: BiliPage
      if (zone.kind === 'ugc') {
        const items = await fetchUgc(zone)
        if (!items.length) throw new Error('榜单是空的')
        result = { updatedAt: Date.now(), zone: zone.key, items, page: 1, order: 0, total: items.length, hasNext: false }
      } else {
        const res = await fetchPgcIndex(zone, page, order)
        if (!res.items.length && page > 1) throw new Error('这一页没有内容了')
        result = {
          updatedAt: Date.now(),
          zone: zone.key,
          items: res.items,
          page,
          order,
          total: res.total,
          hasNext: res.hasNext
        }
      }
      memory = { ...(memory ?? {}), [key]: { at: Date.now(), page: result } }
      persist()
      return result
    } catch (err) {
      // 接口挂了但手里有同参数旧数据，就先顶上
      if (cached) return cached.page
      throw err
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, job)
  return job
}
