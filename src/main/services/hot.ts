import type { HotBoard, HotData, HotItem, HotPlatform, Site } from '@shared/types'
import { asArray, buildCmsUrl, isCmsOk } from './cms'
import { fetchText, parseLooseJson } from './http'
import { getSites } from './sites'
import { readStore, writeStore } from './store'

/**
 * 当前热播：从优酷 / 爱奇艺 / 腾讯视频的公开榜单接口里抓「现在正在热播」的电影和电视剧。
 *
 * 这三家的接口都不在文档里，是靠观察各自榜单页实际发出的请求定位的：
 * - 爱奇艺：pcw-api 推荐列表，mode=11 就是热播排序；
 * - 腾讯视频：榜单页自己调的 trpc 热搜接口，按频道路由返回分组结果；
 * - 优酷：移动端榜单页是服务端渲染的，数据直接埋在 HTML 的 itemMap 里。
 *
 * 任何一个平台挂掉只让那一块自己报错，不影响其它块。
 */

const TTL = 20 * 60 * 1000
const STALE = 6 * 60 * 60 * 1000
const LIMIT = 24

let cache: { at: number; data: HotData } | null = null
let inflight: Promise<HotData> | null = null
/** 海报是榜单返回后再补的，补完通知界面就地更新，不阻塞首屏 */
let onUpdate: ((data: HotData) => void) | null = null

export function onHotDataUpdate(cb: (data: HotData) => void): void {
  onUpdate = cb
}

/** 片名里常带营销尾巴（「谷雨💥惊天骗局」），拆掉只留正片名 */
function cleanTitle(raw: string): { title: string; pitch?: string } {
  const text = raw.replace(/\s+/g, ' ').trim()
  const cut = text.split(/[💥·•丨|]/)[0].trim()
  const pitch = cut.length < text.length ? text.slice(cut.length).replace(/^[💥·•丨|\s]+/, '').trim() : ''
  return { title: cut || text, pitch: pitch || undefined }
}

function trim(text: string | undefined, max = 60): string | undefined {
  if (!text) return undefined
  const s = text.replace(/\s+/g, ' ').trim()
  if (!s) return undefined
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** 剧集显示的「更新到第几集 / 全几集」，拿不到时退回年份 */
function tvMeta(raw: Record<string, unknown>): string | undefined {
  const count = Number(raw.videoCount ?? 0)
  const latest = Number(raw.latestOrder ?? 0)
  if (count > 1) return `全 ${count} 集`
  if (latest > 0) return `更新至 ${latest} 集`
  const period = String(raw.period ?? '').slice(0, 6)
  return period || undefined
}

/**
 * 爱奇艺：channel_id 1 电影 / 2 电视剧，mode=11 是热播排序。
 * 这个接口一页给几条很不稳定（电影经常只回 3 条），所以固定翻三页再合并去重。
 */
async function fetchIqiyi(kind: 'movie' | 'tv'): Promise<HotItem[]> {
  const channel = kind === 'movie' ? 1 : 2
  const list: Array<Record<string, unknown>> = []
  let failed = 0
  for (const page of [1, 2, 3]) {
    const url =
      'https://pcw-api.iqiyi.com/search/recommend/list' +
      `?channel_id=${channel}&data_type=1&mode=11&page_id=${page}&ret_num=${LIMIT}`
    try {
      const text = await fetchText(url, {
        timeout: 12,
        header: { Referer: 'https://www.iqiyi.com/', Accept: 'application/json' }
      })
      const payload = JSON.parse(text) as { data?: { list?: Array<Record<string, unknown>> } }
      if (Array.isArray(payload.data?.list)) list.push(...payload.data!.list!)
    } catch {
      failed++
    }
  }
  if (!list.length) throw new Error(failed ? '爱奇艺接口没有返回列表' : '爱奇艺没有返回列表')

  const seen = new Set<string>()
  const out: HotItem[] = []
  for (const raw of list) {
    const name = String(raw.name ?? raw.albumName ?? '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const { title, pitch } = cleanTitle(name)
    const categories = Array.isArray(raw.categories) ? raw.categories.map(String) : []
    out.push({
      id: `iqiyi-${String(raw.tvId ?? title)}`,
      title,
      platform: 'iqiyi',
      kind,
      cover: String(raw.imageUrl ?? raw.albumImageUrl ?? '').replace(/^http:/, 'https:') || undefined,
      pitch: pitch ?? trim(String(raw.description ?? ''), 54),
      meta: kind === 'movie' ? categories.slice(0, 6).join('/') || undefined : tvMeta(raw),
      link: String(raw.playUrl ?? '').replace(/^http:/, 'https:') || undefined
    })
  }
  return out.slice(0, LIMIT)
}

/**
 * 腾讯视频：榜单页调的是 trpc 热搜接口，`ChannelID` 留空会一次性返回
 * 「热搜 / 电影 / 电视剧 / 综艺 …」所有分组，按 ChannelName 取自己要的那组。
 */
async function fetchTencentAll(): Promise<Record<string, Array<Record<string, unknown>>>> {
  const url =
    'https://pbaccess.video.qq.com/trpc.tencentvideohotlistdata.hotlistdata.DoSearchHotListHttp' +
    '/getSearchHotListHttp?ChannelID=&PageSize=50&PageNum=0&SceneID=2'
  const text = await fetchText(url, {
    timeout: 12,
    header: { Referer: 'https://v.qq.com/', Accept: 'application/json' }
  })
  const payload = JSON.parse(text) as {
    data?: { Results?: Array<{ ChannelName?: string; Result?: { ListInfo?: unknown[] } }> }
  }
  const groups: Record<string, Array<Record<string, unknown>>> = {}
  for (const r of payload.data?.Results ?? []) {
    const name = String(r.ChannelName ?? '')
    const list = r.Result?.ListInfo
    if (name && Array.isArray(list)) groups[name] = list as Array<Record<string, unknown>>
  }
  if (!Object.keys(groups).length) throw new Error('腾讯视频没有返回榜单')
  return groups
}

async function fetchTencent(
  kind: 'movie' | 'tv',
  groups: Record<string, Array<Record<string, unknown>>>
): Promise<HotItem[]> {
  const list = kind === 'movie' ? groups['电影'] : groups['电视剧']
  if (!Array.isArray(list)) throw new Error('腾讯视频没有这一组榜单')
  const out: HotItem[] = []
  for (const raw of list) {
    const { title, pitch } = cleanTitle(String(raw.Query ?? ''))
    if (!title) continue
    out.push({
      id: `tencent-${String(raw.ID ?? title)}`,
      title,
      platform: 'tencent',
      kind,
      cover: String(raw.HzImgURL ?? '').replace(/^http:/, 'https:') || undefined,
      pitch: pitch ?? trim(String(raw.SecondTitle ?? ''), 54),
      meta: raw.HotLevel ? `热度 ${Number(raw.HotLevel).toLocaleString('en-US')}` : undefined,
      link: String(raw.ID ?? '')
        ? `https://v.qq.com/x/cover/${String(raw.ID)}.html`
        : undefined
    })
  }
  return out.slice(0, LIMIT)
}

/**
 * 优酷：移动端榜单页 SSR，数据在 `"itemMap":[ ... ]` 里。
 * 每条是 { summary, img, title, action:{ value: 剧集id } }，title 常带 💥 卖点尾巴。
 */
function parseYouku(html: string): HotItem[] {
  const out: HotItem[] = []
  const seen = new Set<string>()
  const mark = '"itemMap":['
  let from = 0

  while (true) {
    const start = html.indexOf(mark, from)
    if (start < 0) break
    const arrStart = start + mark.length - 1
    // 找到这个数组的右括号（括号配平，字符串里的括号不考虑：优酷这批数据里没有）
    let depth = 0
    let end = -1
    for (let i = arrStart; i < html.length; i++) {
      const ch = html[i]
      if (ch === '[') depth++
      else if (ch === ']') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end < 0) break
    const raw = html.slice(arrStart, end + 1)
    from = end + 1
    let items: unknown
    try {
      items = JSON.parse(raw)
    } catch {
      continue
    }
    if (!Array.isArray(items)) continue

    for (const it of items as Array<Record<string, unknown>>) {
      const rawTitle = String(it.title ?? '').trim()
      if (!rawTitle) continue
      const { title, pitch } = cleanTitle(rawTitle)
      if (!title || seen.has(title)) continue
      // 丢掉导航/广告类的伪条目
      if (/^(正在热播|热播榜|排行榜|更多|立即播放|开通会员|广告)$/.test(title)) continue
      seen.add(title)
      const summary = String(it.summary ?? '')
      const action = (it.action ?? {}) as { value?: string; type?: string }
      const isShow = action.type === 'JUMP_TO_SHOW'
      out.push({
        id: `youku-${action.value ?? title}`,
        title,
        platform: 'youku',
        kind: /集|更新至|全\d+/.test(summary) ? 'tv' : 'movie',
        cover: String(it.img ?? '').replace(/^http:/, 'https:') || undefined,
        pitch: pitch ?? trim(String(it.subtitle ?? ''), 54),
        meta: trim(summary, 12),
        link: isShow && action.value ? `https://v.youku.com/v_show/id_${action.value}.html` : undefined
      })
    }
  }
  return out
}

async function fetchYouku(): Promise<HotItem[]> {
  const html = await fetchText('https://m.youku.com/rank', {
    timeout: 15,
    header: {
      Referer: 'https://m.youku.com/',
      'User-Agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    }
  })
  const items = parseYouku(html)
  if (!items.length) throw new Error('优酷榜单页没有解析出内容')
  return items.slice(0, LIMIT * 2)
}

/**
 * 芒果TV：站内搜索的「热搜榜」接口。它要求带一个设备号，任意 UUID 都能用
 * （实测过期/伪造的 did 一样返回榜单），所以这里自己造一个，避免跨用户共享标识。
 */
async function fetchMgtv(): Promise<Array<{ label: string; kind: 'movie' | 'tv' | 'mix'; items: HotItem[] }>> {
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
      topList?: Array<{
        label?: string
        data?: Array<{ name?: string; index?: number; icon?: string }>
      }>
    }
  }

  const groups = payload.data?.topList ?? []
  const out: Array<{ label: string; kind: 'movie' | 'tv' | 'mix'; items: HotItem[] }> = []
  for (const group of groups) {
    const label = String(group.label ?? '').trim()
    // 页面只放影视内容：综艺 / 动漫 / 热门混合榜一律不要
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
        id: `mgtv-${label}-${name}`,
        title: name,
        platform: 'mgtv',
        kind,
        meta: raw.index ? `${label}热搜第 ${raw.index}` : undefined,
        pitch: raw.icon === 'up' ? '热度上升' : raw.icon === 'new' ? '新上榜' : undefined,
        link: `https://so.mgtv.com/so?k=${encodeURIComponent(name)}`
      })
    }
    if (items.length) out.push({ label, kind, items: items.slice(0, LIMIT) })
  }
  if (!out.length) throw new Error('芒果TV 热搜榜没有返回内容')
  return out
}

/**
 * 央视：央视网只有综合性的热搜榜（今日说法、新闻联播这些栏目都混在里面），
 * 单独的影视剧榜单已经下线了，所以这里取站内「电视剧」检索结果当剧集来源，
 * 再把盛典/晚会这类非剧集的条目筛掉。页面是 SSR 的，直接用正则取 title。
 */
/**
 * 搜狐视频：频道页是 GBK 的服务端渲染，首页大图轮播区（focus-item）里
 * 每个条目带 `item-info-title`（片名）、`item-info-brief`（一句话卖点）和
 * `data-bgimage`（封面）。三样都能直接对上，是最省事的一家。
 */
export async function fetchSohu(kind: 'movie' | 'tv' | 'doc'): Promise<HotItem[]> {
  // 剧集频道实际数据在 /drama/ 上（/tv/ 只有壳，内容全是 JS 拉的）
  const seg = kind === 'movie' ? 'movie' : kind === 'tv' ? 'drama' : 'documentary'
  const html = await fetchText(`https://tv.sohu.com/${seg}/`, {
    timeout: 15,
    encoding: 'gbk',
    header: { Referer: 'https://tv.sohu.com/' }
  })
  const out: HotItem[] = []
  const seen = new Set<string>()
  const re =
    /class="item-info-title">([^<]{1,40})<\/h2>[\s\S]{0,800}?class="item-info-brief">([^<]*)<[\s\S]{0,900}?data-bgimage="([^"]+)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const title = m[1].replace(/&amp;/g, '&').trim()
    if (!title || seen.has(title)) continue
    seen.add(title)
    const pic = m[3].replace(/^https?:/, '')
    out.push({
      id: `sohu-${kind}-${title}`,
      title,
      platform: 'sohu',
      kind,
      cover: pic ? `https:${pic.startsWith('//') ? pic : `//${pic}`}` : undefined,
      pitch: m[2] ? m[2].trim() || undefined : undefined,
      meta: kind === 'movie' ? '搜狐电影' : kind === 'tv' ? '搜狐剧集' : '搜狐纪录片',
      link: `https://tv.sohu.com/${seg}/`
    })
  }
  // 纪录片频道是另一套模板：`data-bgimage` + `class="title-text"`，没有 focus-item
  if (!out.length) {
    const re2 = /data-bgimage="([^"]+)"[\s\S]{0,700}?class="title-text">([^<]{1,40})</g
    let m2: RegExpExecArray | null
    while ((m2 = re2.exec(html))) {
      const title = m2[2].replace(/&amp;/g, '&').trim()
      if (!title || seen.has(title)) continue
      seen.add(title)
      const pic = m2[1].replace(/^https?:/, '')
      out.push({
        id: `sohu-${kind}-${title}`,
        title,
        platform: 'sohu',
        kind,
        cover: pic ? `https:${pic.startsWith('//') ? pic : `//${pic}`}` : undefined,
        meta: kind === 'movie' ? '搜狐电影' : kind === 'tv' ? '搜狐剧集' : '搜狐纪录片',
        link: `https://tv.sohu.com/${seg}/`
      })
    }
  }
  if (!out.length) {
    throw new Error(
      `搜狐频道页没有解析出内容（${html.length} 字节，含 bgimage ${(html.match(/data-bgimage/g) ?? []).length} 处）`
    )
  }
  return out.slice(0, LIMIT)
}

const CCTV_NOISE = /(盛典|晚会|颁奖|访谈|开讲|节目|直播|花絮|预告|纪录片|动画|栏目)/

async function fetchCctv(): Promise<HotItem[]> {
  const html = await fetchText(
    `https://search.cctv.com/search.php?qtext=${encodeURIComponent('电视剧')}&type=video`,
    { timeout: 15, header: { Referer: 'https://tv.cctv.com/' } }
  )
  const out: HotItem[] = []
  const seen = new Set<string>()
  const re = /title="([^"]{2,26})"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const raw = m[1].replace(/^电视剧《?/, '').replace(/》$/, '').replace(/（电视剧）$/, '').trim()
    if (raw.length < 2 || raw.length > 18) continue
    if (CCTV_NOISE.test(raw) || seen.has(raw)) continue
    seen.add(raw)
    out.push({
      id: `cctv-${raw}`,
      title: raw,
      platform: 'cctv',
      kind: 'tv',
      meta: '央视剧集',
      link: `https://search.cctv.com/search.php?qtext=${encodeURIComponent(raw)}&type=video`
    })
  }
  if (!out.length) throw new Error('央视剧集没有解析出内容')
  return out.slice(0, 16)
}

/** 海报补齐：芒果、央视这两家榜单里不带封面，用聚合站按片名精确匹配取一张图 */
const posterCache = new Map<string, string>()
const POSTER_STORE = 'hot-poster-cache'
let posterHydrated = false

/** 芒果/央视榜单的海报映射也落盘，重启后不用重新按片名去采集站找一遍 */
async function hydratePosterCache(): Promise<void> {
  if (posterHydrated) return
  posterHydrated = true
  const saved = await readStore<{ map?: Record<string, string> }>(POSTER_STORE, {})
  for (const [k, v] of Object.entries(saved.map ?? {})) {
    if (!posterCache.has(k)) posterCache.set(k, v)
  }
}

function persistPosterCache(): void {
  writeStore(POSTER_STORE, { map: Object.fromEntries(posterCache) })
}

function normalizeName(name: string): string {
  return name.replace(/[\s·:：!！?？'"《》()（）\[\]【】]/g, '').toLowerCase()
}

async function lookupPoster(title: string, sites: Site[]): Promise<string | undefined> {
  await hydratePosterCache()
  const key = normalizeName(title)
  if (posterCache.has(key)) return posterCache.get(key) || undefined
  const want = key
  for (const site of sites) {
    try {
      const url = buildCmsUrl(site, { ac: 'detail', wd: title, pg: 1 })
      const text = await fetchText(url, { timeout: 6 })
      const payload = parseLooseJson<Record<string, unknown>>(text)
      if (!isCmsOk(payload)) continue
      const hit = asArray<Record<string, unknown>>(payload.list).find(
        (v) => normalizeName(String(v.vod_name ?? v.name ?? '')) === want
      )
      const pic = String(hit?.vod_pic ?? hit?.pic ?? '').trim()
      if (/^https?:\/\//.test(pic)) {
        posterCache.set(key, pic)
        persistPosterCache()
        return pic
      }
    } catch {
      // 换下一站
    }
  }
  posterCache.set(key, '')
  persistPosterCache()
  return undefined
}

/** 并发的把缺图条目补上，最多同时 4 个请求，整体不超过 ~12 秒 */
export async function fillPosters(boards: HotBoard[]): Promise<void> {
  const missing = boards.flatMap((b) => b.items).filter((i) => !i.cover)
  if (!missing.length) return
  let sites: Site[] = []
  try {
    // 只要标准苹果CMS 接口的采集站（type 可能是 3 或 'cms'，不靠它判断）
    sites = (await getSites())
      .filter((s) => /api\.php|provide\/vod/i.test(s.api) && !/\{cat\}/i.test(s.api))
      .slice(0, 6)
  } catch {
    return
  }
  if (!sites.length) return

  const queue = [...missing]
  const worker = async (): Promise<void> => {
    for (;;) {
      const item = queue.shift()
      if (!item) return
      // 带「粤语版 / 潮汕话版」这类尾巴的，先用原名找，再退回主干名
      const bare = item.title.replace(/\s+\S{1,6}版$/, '').trim()
      const pic =
        (await lookupPoster(item.title, sites)) ||
        (bare && bare !== item.title ? await lookupPoster(bare, sites) : undefined)
      if (pic) item.cover = pic
    }
  }
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, 30000))
  await Promise.race([Promise.all(Array.from({ length: 10 }, worker)).then(() => undefined), deadline])
}

async function build(): Promise<HotData> {
  const boards: HotBoard[] = []

  const tencent = fetchTencentAll().catch((err: Error) => err)

  const [iqMovie, iqTv, youku, tencentGroups, mgtv, cctv] = await Promise.all([
    fetchIqiyi('movie').catch((err: Error) => err),
    fetchIqiyi('tv').catch((err: Error) => err),
    fetchYouku().catch((err: Error) => err),
    tencent,
    fetchMgtv().catch((err: Error) => err),
    fetchCctv().catch((err: Error) => err)
  ])

  const push = (
    key: string,
    platform: HotPlatform,
    label: string,
    kind: 'movie' | 'tv' | 'mix',
    link: string,
    result: HotItem[] | Error
  ): void => {
    if (result instanceof Error) {
      boards.push({ key, platform, label, kind, link, items: [], error: result.message })
    } else {
      boards.push({ key, platform, label, kind, link, items: result })
    }
  }

  push('iqiyi-movie', 'iqiyi', '爱奇艺 · 热播电影', 'movie', 'https://www.iqiyi.com/dianying/', iqMovie)
  push('iqiyi-tv', 'iqiyi', '爱奇艺 · 热播剧集', 'tv', 'https://www.iqiyi.com/dianshiju/', iqTv)

  if (tencentGroups instanceof Error) {
    push('tencent-movie', 'tencent', '腾讯视频 · 热播电影', 'movie', 'https://v.qq.com/channel/movie', tencentGroups)
    push('tencent-tv', 'tencent', '腾讯视频 · 热播剧集', 'tv', 'https://v.qq.com/channel/tv', tencentGroups)
  } else {
    push(
      'tencent-movie',
      'tencent',
      '腾讯视频 · 热播电影',
      'movie',
      'https://v.qq.com/channel/movie',
      await fetchTencent('movie', tencentGroups).catch((err: Error) => err)
    )
    push(
      'tencent-tv',
      'tencent',
      '腾讯视频 · 热播剧集',
      'tv',
      'https://v.qq.com/channel/tv',
      await fetchTencent('tv', tencentGroups).catch((err: Error) => err)
    )
  }

  if (youku instanceof Error) {
    push('youku-hot', 'youku', '优酷 · 正在热播', 'mix', 'https://www.youku.com/', youku)
  } else {
    const movie = youku.filter((i) => i.kind === 'movie')
    const tv = youku.filter((i) => i.kind === 'tv')
    push('youku-movie', 'youku', '优酷 · 热播电影', 'movie', 'https://www.youku.com/', movie)
    push('youku-tv', 'youku', '优酷 · 热播剧集', 'tv', 'https://www.youku.com/', tv)
  }
  if (mgtv instanceof Error) {
    push('mgtv-hot', 'mgtv', '芒果TV · 热搜榜', 'mix', 'https://www.mgtv.com/', mgtv)
  } else {
    mgtv.forEach((g, i) => {
      push(`mgtv-${i}`, 'mgtv', `芒果TV · ${g.label}热搜`, g.kind, 'https://www.mgtv.com/', g.items)
    })
  }
  push('cctv-tv', 'cctv', '央视 · 热播剧集', 'tv', 'https://tv.cctv.com/', cctv)

  const [sohuMovie, sohuTv] = await Promise.all([
    fetchSohu('movie').catch((err: Error) => err),
    fetchSohu('tv').catch((err: Error) => err)
  ])
  push('sohu-movie', 'sohu', '搜狐视频 · 热播电影', 'movie', 'https://tv.sohu.com/movie/', sohuMovie)
  push('sohu-tv', 'sohu', '搜狐视频 · 热播剧集', 'tv', 'https://tv.sohu.com/drama/', sohuTv)

  return { updatedAt: Date.now(), boards }
}

/** 磁盘缓存只读一次；有了它，重启后第一眼也是上次的内容，不用空等 10 秒 */
let diskReady = false

async function hydrateDisk(): Promise<void> {
  if (diskReady) return
  diskReady = true
  const saved = await readStore<{ at: number; data: HotData } | null>('hot-cache', null)
  if (saved?.data?.boards?.length && !cache) cache = saved
}

function persist(): void {
  if (cache) writeStore('hot-cache', { at: cache.at, data: cache.data })
}

export function clearHotCache(): void {
  cache = null
  writeStore('hot-cache', null)
}

export async function getHotData(force = false): Promise<HotData> {
  await hydrateDisk()

  // 有缓存就先给缓存：没过期直接返回，过期了也先返回旧的，回源放到后台，
  // 刷完通过 onUpdate 推给界面（用户看到的永远是「先有内容，再悄悄更新」）
  if (!force && cache) {
    if (Date.now() - cache.at >= TTL) {
      void getHotData(true).catch(() => undefined)
    }
    return cache.data
  }
  if (inflight) return inflight

  inflight = build()
    .then((data) => {
      cache = { at: Date.now(), data }
      persist()
      // 首屏先给出去，缺封面的条目在后台补齐后再推一版
      void fillPosters(data.boards).then(() => {
        if (cache?.data !== data) return
        cache = { at: Date.now(), data }
        persist()
        onUpdate?.(data)
      })
      return data
    })
    .catch((err: Error) => {
      // 抓失败但手里有旧数据：先把旧的给出去，别让页面空着
      if (cache && Date.now() - cache.at < STALE) return cache.data
      throw err
    })
    .finally(() => {
      inflight = null
    })

  return inflight
}