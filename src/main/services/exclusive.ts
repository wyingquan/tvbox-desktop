import type { HotBoard, HotData, HotItem } from '@shared/types'
import { fetchText } from './http'
import { fillPosters } from './hot'
import { readStore, writeStore } from './store'

/**
 * 独播资源：只收各正版平台自己标了「独播 / 出品」的内容，按网站分块。
 *
 * 各家的独播标记不一样，这里按能拿到的口径来：
 * - 爱奇艺：推荐列表里的 `exclusive === 1`；
 * - 芒果TV：芒果自制内容基本都是独播，取站内热搜里的电影 / 电视剧两组；
 * - 哔哩哔哩：番剧排行榜里 `copyright === 'dujia'`（独播），分番剧和国创两组。
 *
 * 腾讯视频和优酷的接口里没有独播角标，页面上给它们保留「本站独播专区」入口，
 * 免得用热播榜冒充独播。
 */

const TTL = 20 * 60 * 1000
const LIMIT = 24

let cache: { at: number; data: HotData } | null = null
let inflight: Promise<HotData> | null = null

function cleanTitle(raw: string): string {
  return raw.replace(/[💥·•丨|].*$/, '').trim() || raw.trim()
}

/** 爱奇艺独播：exclusive=1 */
async function fetchIqiyiExclusive(kind: 'movie' | 'tv'): Promise<HotItem[]> {
  const channel = kind === 'movie' ? 1 : 2
  const url =
    'https://pcw-api.iqiyi.com/search/recommend/list' +
    `?channel_id=${channel}&data_type=1&mode=11&page_id=1&ret_num=50`
  const text = await fetchText(url, {
    timeout: 12,
    header: { Referer: 'https://www.iqiyi.com/', Accept: 'application/json' }
  })
  const payload = JSON.parse(text) as {
    data?: { list?: Array<Record<string, unknown>> }
  }
  const list = payload.data?.list ?? []
  const out: HotItem[] = []
  for (const raw of list) {
    if (Number(raw.exclusive ?? 0) !== 1) continue
    const name = String(raw.name ?? '').trim()
    if (!name) continue
    out.push({
      id: `iqiyi-ex-${String(raw.tvId ?? name)}`,
      title: cleanTitle(name),
      platform: 'iqiyi',
      kind,
      cover: String(raw.imageUrl ?? '').replace(/^http:/, 'https:') || undefined,
      pitch: String(raw.description ?? '').slice(0, 54) || undefined,
      meta:
        kind === 'movie'
          ? (Array.isArray(raw.categories) ? raw.categories.map(String).slice(0, 2).join('/') : '') ||
            undefined
          : Number(raw.videoCount ?? 0) > 1
            ? `全 ${Number(raw.videoCount)} 集`
            : String(raw.period ?? '').slice(0, 4) || undefined,
      link: String(raw.playUrl ?? '').replace(/^http:/, 'https:') || undefined
    })
    if (out.length >= LIMIT) break
  }
  if (!out.length) throw new Error('爱奇艺没有返回独播内容')
  return out
}

/** 芒果TV：站内热搜里的电影 / 电视剧两组（芒果自制基本独播） */
async function fetchMgtvExclusive(): Promise<Array<{ kind: 'movie' | 'tv'; items: HotItem[] }>> {
  const did = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
  const url =
    'https://mobileso.bz.mgtv.com/pc/suggest/v1?allowedRC=1&_support=10000000' +
    `&uuid=${did}&ticket=&did=${did}&device=pc&osType=mac&osVersion=10_15` +
    `&appVersion=9.1.4&platform=4&seqId=${did}&src=mgtv&q=&pc=20`
  const text = await fetchText(url, {
    timeout: 12,
    header: { Referer: 'https://www.mgtv.com/', Accept: 'application/json' }
  })
  const payload = JSON.parse(text) as {
    data?: {
      topList?: Array<{ label?: string; data?: Array<{ name?: string; index?: number }> }>
    }
  }
  const out: Array<{ kind: 'movie' | 'tv'; items: HotItem[] }> = []
  for (const group of payload.data?.topList ?? []) {
    const label = String(group.label ?? '').trim()
    const kind: 'movie' | 'tv' | null = label.includes('电影')
      ? 'movie'
      : label.includes('电视剧')
        ? 'tv'
        : null
    if (!kind) continue
    const items: HotItem[] = []
    for (const raw of group.data ?? []) {
      const name = String(raw.name ?? '').trim()
      if (!name) continue
      items.push({
        id: `mgtv-ex-${label}-${name}`,
        title: name,
        platform: 'mgtv',
        kind,
        meta: undefined,
        pitch: raw.index ? `${label}热搜第 ${raw.index} · 芒果自制` : '芒果自制',
        link: `https://so.mgtv.com/so?k=${encodeURIComponent(name)}`
      })
    }
    if (items.length) out.push({ kind, items: items.slice(0, LIMIT) })
  }
  if (!out.length) throw new Error('芒果TV 没有返回影视内容')
  return out
}

/** 哔哩哔哩独播：番剧 / 国创排行榜里 copyright === 'dujia' */
async function fetchBili(seasonType: 1 | 4): Promise<HotItem[]> {
  const url = `https://api.bilibili.com/pgc/web/rank/list?day=3&season_type=${seasonType}`
  const text = await fetchText(url, {
    timeout: 12,
    header: {
      Referer: 'https://www.bilibili.com/',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      Accept: 'application/json'
    }
  })
  const payload = JSON.parse(text) as {
    result?: {
      list?: Array<Record<string, unknown>>
    }
  }
  const list = payload.result?.list ?? []
  const out: HotItem[] = []
  for (const raw of list) {
    if (String(raw.copyright ?? '') !== 'dujia') continue
    const title = String(raw.title ?? '').trim()
    if (!title) continue
    const ep = (raw.new_ep ?? {}) as { index_show?: string }
    const kind = seasonType === 1 ? 'tv' : 'tv'
    out.push({
      id: `bili-${String(raw.season_id ?? title)}`,
      title,
      platform: 'bilibili',
      kind,
      cover: String(raw.cover ?? '').replace(/^http:/, 'https:') || undefined,
      pitch: String(raw.rating ?? '') ? `${String(raw.rating)}` : undefined,
      meta: ep.index_show || (seasonType === 1 ? 'B站独播番剧' : 'B站独播国创'),
      link: raw.season_id ? `https://www.bilibili.com/bangumi/play/ss${String(raw.season_id)}` : undefined
    })
    if (out.length >= LIMIT) break
  }
  if (!out.length) throw new Error('哔哩哔哩没有返回独播内容')
  return out
}

async function build(): Promise<HotData> {
  const boards: HotBoard[] = []

  const push = (
    key: string,
    platform: HotBoard['platform'],
    label: string,
    kind: HotBoard['kind'],
    link: string,
    result: HotItem[] | Error
  ): void => {
    boards.push({
      key,
      platform,
      label,
      kind,
      link,
      items: result instanceof Error ? [] : result,
      error: result instanceof Error ? result.message : undefined
    })
  }

  const [iqTv, iqMovie, mgtv, biliBangumi, biliGuochuang] = await Promise.all([
    fetchIqiyiExclusive('tv').catch((err: Error) => err),
    fetchIqiyiExclusive('movie').catch((err: Error) => err),
    fetchMgtvExclusive().catch((err: Error) => err),
    fetchBili(1).catch((err: Error) => err),
    fetchBili(4).catch((err: Error) => err)
  ])

  push('ex-iqiyi-tv', 'iqiyi', '爱奇艺 · 独播剧集', 'tv', 'https://www.iqiyi.com/dianshiju/', iqTv)
  push('ex-iqiyi-movie', 'iqiyi', '爱奇艺 · 独播电影', 'movie', 'https://www.iqiyi.com/dianying/', iqMovie)

  if (mgtv instanceof Error) {
    push('ex-mgtv', 'mgtv', '芒果TV · 独播内容', 'mix', 'https://www.mgtv.com/', mgtv)
  } else {
    mgtv.forEach((g, i) => {
      push(
        `ex-mgtv-${i}`,
        'mgtv',
        g.kind === 'movie' ? '芒果TV · 独播电影' : '芒果TV · 独播剧集',
        g.kind,
        'https://www.mgtv.com/',
        g.items
      )
    })
  }

  push(
    'ex-bili-bangumi',
    'bilibili',
    '哔哩哔哩 · 独播番剧',
    'tv',
    'https://www.bilibili.com/anime/',
    biliBangumi
  )
  push(
    'ex-bili-guochuang',
    'bilibili',
    '哔哩哔哩 · 独播国创',
    'tv',
    'https://www.bilibili.com/guochuang/',
    biliGuochuang
  )

  await fillPosters(boards)

  return { updatedAt: Date.now(), boards }
}

/** 同样的套路：先把上次的结果铺出来，后台再回源 */
let diskReady = false

async function hydrateDisk(): Promise<void> {
  if (diskReady) return
  diskReady = true
  const saved = await readStore<{ at: number; data: HotData } | null>('exclusive-cache', null)
  if (saved?.data?.boards?.length && !cache) cache = saved
}

let onUpdate: ((data: HotData) => void) | null = null
export function onExclusiveDataUpdate(cb: (data: HotData) => void): void {
  onUpdate = cb
}

export function clearExclusiveCache(): void {
  cache = null
  writeStore('exclusive-cache', null)
}

export async function getExclusiveData(force = false): Promise<HotData> {
  await hydrateDisk()

  if (!force && cache) {
    if (Date.now() - cache.at >= TTL) {
      void getExclusiveData(true).catch(() => undefined)
    }
    return cache.data
  }
  if (inflight) return inflight
  inflight = build()
    .then((data) => {
      cache = { at: Date.now(), data }
      writeStore('exclusive-cache', { at: cache.at, data })
      onUpdate?.(data)
      return data
    })
    .catch((err: Error) => {
      if (cache) return cache.data
      throw err
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}