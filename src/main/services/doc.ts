import type { HotBoard, HotData, HotItem } from '@shared/types'
import { fetchText } from './http'
import { fetchSohu, fillPosters } from './hot'
import { readStore, writeStore } from './store'

/**
 * 纪录片专题：把几家正版平台的纪录片频道汇到一起。
 *
 * 各家的数据形态差别很大：
 * - 爱奇艺：pcw-api 的 channel_id=3，一页只给 3~5 条，得多翻几页拼起来；
 * - 腾讯视频：直接取热搜接口里的「纪录片」分组；
 * - 央视：站内搜「纪录片」，把「纪录片《X》」这种前缀洗干净；
 * - 搜狐：频道页 SSR，走和电影/剧集同一套解析；
 * - 芒果TV：接口里没有纪录片榜（站内搜索也只给关键词联想），页面只留入口。
 *
 * 缓存策略和其它页一致：先给盘上的，后台回源刷新完再推。
 */

const TTL = 20 * 60 * 1000
const STALE = 6 * 60 * 60 * 1000
const LIMIT = 24

let cache: { at: number; data: HotData } | null = null
let inflight: Promise<HotData> | null = null
let diskReady = false
let onUpdate: ((data: HotData) => void) | null = null

export function onDocDataUpdate(cb: (data: HotData) => void): void {
  onUpdate = cb
}

export function clearDocCache(): void {
  cache = null
  writeStore('doc-cache', null)
}

async function hydrateDisk(): Promise<void> {
  if (diskReady) return
  diskReady = true
  const saved = await readStore<{ at: number; data: HotData } | null>('doc-cache', null)
  if (saved?.data?.boards?.length && !cache) cache = saved
}

function trim(text: string | undefined, max = 60): string | undefined {
  const s = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return undefined
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** 爱奇艺：channel_id=3 是纪录片，一页太少，翻三页再合并 */
async function fetchIqiyiDoc(): Promise<HotItem[]> {
  const out: HotItem[] = []
  const seen = new Set<string>()
  for (const page of [1, 2, 3]) {
    const url =
      'https://pcw-api.iqiyi.com/search/recommend/list' +
      `?channel_id=3&data_type=1&mode=11&page_id=${page}&ret_num=24`
    try {
      const text = await fetchText(url, {
        timeout: 12,
        header: { Referer: 'https://www.iqiyi.com/', Accept: 'application/json' }
      })
      const payload = JSON.parse(text) as { data?: { list?: Array<Record<string, unknown>> } }
      for (const raw of payload.data?.list ?? []) {
        const title = String(raw.name ?? '').trim()
        if (!title || seen.has(title)) continue
        seen.add(title)
        out.push({
          id: `iqiyi-doc-${String(raw.tvId ?? title)}`,
          title,
          platform: 'iqiyi',
          kind: 'doc',
          cover: String(raw.imageUrl ?? '').replace(/^http:/, 'https:') || undefined,
          pitch: trim(String(raw.description ?? ''), 56),
          meta: trim(String(raw.categories ?? ''), 20) || '纪录片',
          link: raw.playUrl ? String(raw.playUrl) : 'https://www.iqiyi.com/jilupian/'
        })
      }
    } catch {
      // 少一页就少一页，不整块失败
    }
  }
  if (!out.length) throw new Error('爱奇艺纪录片没有返回内容')
  return out.slice(0, LIMIT)
}

/** 腾讯视频：热搜接口里的「纪录片」分组 */
async function fetchTencentDoc(): Promise<HotItem[]> {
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
  const group = (payload.data?.Results ?? []).find((r) => String(r.ChannelName) === '纪录片')
  const list = group?.Result?.ListInfo
  if (!Array.isArray(list) || !list.length) throw new Error('腾讯视频没有纪录片榜单')
  const out: HotItem[] = []
  for (const item of list as Array<Record<string, unknown>>) {
    const title = String(item.Query ?? '').trim()
    if (!title) continue
    out.push({
      id: `tencent-doc-${String(item.ID ?? title)}`,
      title,
      platform: 'tencent',
      kind: 'doc',
      cover: String(item.HzImgURL ?? '').replace(/^http:/, 'https:') || undefined,
      pitch: trim(String(item.SecondTitle ?? ''), 54),
      meta: item.HotLevel ? `热度 ${Number(item.HotLevel).toLocaleString('en-US')}` : '纪录片',
      link: String(item.ID ?? '') ? `https://v.qq.com/x/cover/${String(item.ID)}.html` : undefined
    })
  }
  return out.slice(0, LIMIT)
}

/** 央视：站内检索，清洗「纪录片《X》」「《X（纪录片）》」这类写法 */
const CCTV_DOC_NOISE = /(盛典|晚会|颁奖|访谈|开讲|节目|直播|花絮|预告|动画|栏目)/

async function fetchCctvDoc(): Promise<HotItem[]> {
  const html = await fetchText(
    `https://search.cctv.com/search.php?qtext=${encodeURIComponent('纪录片')}&type=video`,
    { timeout: 15, header: { Referer: 'https://tv.cctv.com/' } }
  )

  const out: HotItem[] = []
  const seen = new Set<string>()

  /** 标题清洗：去掉「纪录片《X》」「《X（纪录片）》」这类包装 */
  const clean = (raw: string): string => {
    let t = raw.replace(/\s+/g, ' ').trim()
    // 反复剥壳：「纪录片《X》」「《X》（纪录片）」「四集电视纪录片《X》」都收成 X
    for (let i = 0; i < 3; i += 1) {
      t = t
        .replace(/^纪录片/, '')
        .replace(/\s*[（(]纪录片[）)]$/, '')
        .replace(/纪录片$/, '')
        .replace(/^《(.*)》$/, '$1')
        .trim()
    }
    const inner = /^[^《》]{0,8}《([^》]{2,26})》$/.exec(t)
    return inner ? inner[1] : t
  }

  const accept = (title: string): boolean =>
    title.length >= 2 && title.length <= 26 && !CCTV_DOC_NOISE.test(title) && !seen.has(title)

  /**
   * 结果页里每条都有一张 243×307 的竖版海报（img_1、img_2…），
   * 跟在它后面的第一个 title 就是这条的标题。之前只抓了标题、把图丢了，
   * 界面上就只剩「深蓝渐变 + 片名」的占位块。
   */
  const imgRe = /<img[^>]*?src="([^"]+)"[^>]*?id="img_(\d+)"[^>]*?>/g
  const blocks: Array<{ end: number; cover: string }> = []
  let m: RegExpExecArray | null
  while ((m = imgRe.exec(html))) {
    const cover = m[1].replace(/^http:/, 'https:')
    if (!/cctvpic\.com/.test(cover)) continue
    blocks.push({ end: m.index + m[0].length, cover })
  }

  for (let i = 0; i < blocks.length; i += 1) {
    const from = blocks[i].end
    // 只在这条自己的范围内找标题，别串到下一条
    const to = blocks[i + 1]?.end ?? Math.min(html.length, from + 4000)
    const seg = html.slice(from, to)
    const t = /title="([^"]{2,40})"/.exec(seg)
    if (!t) continue
    const title = clean(t[1])
    if (!accept(title)) continue
    seen.add(title)
    out.push({
      id: `cctv-doc-${title}`,
      title,
      platform: 'cctv',
      kind: 'doc',
      meta: '央视纪录片',
      cover: blocks[i].cover,
      link: `https://search.cctv.com/search.php?qtext=${encodeURIComponent(title)}&type=video`
    })
    if (out.length >= LIMIT) break
  }

  // 页面结构变了、一张图都没解析出来时，退回「只有标题」的老路子，至少不空屏
  if (!out.length) {
    const titleRe = /title="([^"]{2,40})"/g
    while ((m = titleRe.exec(html))) {
      const title = clean(m[1])
      if (!accept(title)) continue
      seen.add(title)
      out.push({
        id: `cctv-doc-${title}`,
        title,
        platform: 'cctv',
        kind: 'doc',
        meta: '央视纪录片',
        link: `https://search.cctv.com/search.php?qtext=${encodeURIComponent(title)}&type=video`
      })
    }
  }

  if (!out.length) throw new Error('央视纪录片没有解析出内容')
  return out.slice(0, LIMIT)
}

async function build(): Promise<HotData> {
  const boards: HotBoard[] = []
  const push = (
    key: string,
    platform: HotBoard['platform'],
    label: string,
    link: string,
    result: HotItem[] | Error
  ): void => {
    if (result instanceof Error) {
      boards.push({ key, platform, label, kind: 'doc', link, items: [], error: result.message })
    } else {
      boards.push({ key, platform, label, kind: 'doc', link, items: result })
    }
  }

  const [iqiyi, tencent, cctv, sohu] = await Promise.all([
    fetchIqiyiDoc().catch((err: Error) => err),
    fetchTencentDoc().catch((err: Error) => err),
    fetchCctvDoc().catch((err: Error) => err),
    fetchSohu('doc').catch((err: Error) => err)
  ])

  push('doc-iqiyi', 'iqiyi', '爱奇艺 · 纪录片', 'https://www.iqiyi.com/jilupian/', iqiyi)
  push('doc-tencent', 'tencent', '腾讯视频 · 纪录片', 'https://v.qq.com/channel/doc', tencent)
  push('doc-cctv', 'cctv', '央视 · 纪录片', 'https://tv.cctv.com/jilupian/', cctv)
  push('doc-sohu', 'sohu', '搜狐视频 · 纪录片', 'https://tv.sohu.com/documentary/', sohu)

  return { updatedAt: Date.now(), boards }
}

export async function getDocData(force = false): Promise<HotData> {
  await hydrateDisk()

  if (!force && cache) {
    if (Date.now() - cache.at >= TTL) {
      void getDocData(true).catch(() => undefined)
    }
    return cache.data
  }
  if (inflight) return inflight

  inflight = build()
    .then((data) => {
      cache = { at: Date.now(), data }
      writeStore('doc-cache', { at: cache.at, data })
      // 央视、搜狐这两块没封面，后台补齐再推一版
      void fillPosters(data.boards).then(() => {
        if (cache?.data !== data) return
        cache = { at: Date.now(), data }
        writeStore('doc-cache', { at: cache.at, data })
        onUpdate?.(data)
      })
      return data
    })
    .catch((err: Error) => {
      if (cache && Date.now() - cache.at < STALE) return cache.data
      throw err
    })
    .finally(() => {
      inflight = null
    })

  return inflight
}
