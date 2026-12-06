import type { BiliVideoItem, BiliVideoPlay } from '@shared/types'
import { fetchJson } from './http'
import { readStore, writeStore } from './store'

/**
 * B站单个视频（UGC 稿件）的收藏与播放。
 *
 * 「B站导航」原来只有整库片单（电影/番剧…）和几个榜单，一个具体的
 * `bilibili.com/video/BVxxxx` 是进不去的。这里补一条口子：粘贴 BV 号或视频链接
 * 就把它收进自己的列表，点开直接用内置播放器播。
 *
 * 没用官方播放器 iframe：Electron 里第三方 iframe 会被 X-Frame/CSP 和登录态折腾，
 * 而且没法用外部播放器。直接拿 `x/player/playurl` 的 durl（mp4 分段直链）更稳，
 * 代价是清晰度受游客身份限制（一般 720P），高清还是去 B 站看。
 */

const STORE = 'bili-videos'

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const HEADER: Record<string, string> = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/'
}

interface ViewData {
  bvid: string
  title: string
  pic?: string
  duration?: number
  pubdate?: number
  cid?: number
  owner?: { name?: string }
  pages?: Array<{ cid?: number; page?: number; part?: string }>
}

interface ApiResp<T> {
  code: number
  message?: string
  data?: T
}

/** 从整条链接里抠 BV 号：手机分享、带一堆 track 参数的都能认 */
export function parseBvid(input: string): string | null {
  const text = (input ?? '').trim()
  if (!text) return null
  const direct = /^(BV[0-9A-Za-z]{10})$/.exec(text)
  if (direct) return direct[1]
  const inUrl = /(BV[0-9A-Za-z]{10})/.exec(text)
  return inUrl ? inUrl[1] : null
}

async function fetchView(bvid: string): Promise<ViewData> {
  const res = await fetchJson<ApiResp<ViewData>>(
    `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
    { header: HEADER, timeout: 15000 }
  )
  if (res.code !== 0 || !res.data) {
    throw new Error(res.message || `B站没有返回这个视频（${res.code}）`)
  }
  return res.data
}

export async function listBiliVideos(): Promise<BiliVideoItem[]> {
  const list = await readStore<BiliVideoItem[]>(STORE, [])
  return [...list].sort((a, b) => b.addedAt - a.addedAt)
}

export async function addBiliVideo(input: string): Promise<BiliVideoItem> {
  const bvid = parseBvid(input)
  if (!bvid) throw new Error('没认出 BV 号：粘贴形如 https://www.bilibili.com/video/BV1xx411c7mD 的链接或 BV 号本身')

  const view = await fetchView(bvid)
  const item: BiliVideoItem = {
    bvid,
    title: view.title,
    pic: view.pic,
    owner: view.owner?.name,
    duration: view.duration,
    pubdate: view.pubdate,
    addedAt: Date.now()
  }

  const list = await readStore<BiliVideoItem[]>(STORE, [])
  const next = [item, ...list.filter((v) => v.bvid !== bvid)]
  writeStore(STORE, next)
  return item
}

export async function removeBiliVideo(bvid: string): Promise<void> {
  const list = await readStore<BiliVideoItem[]>(STORE, [])
  writeStore(
    STORE,
    list.filter((v) => v.bvid !== bvid)
  )
}

export async function getBiliVideoPlay(bvid: string): Promise<BiliVideoPlay> {
  const view = await fetchView(bvid)
  const cid = view.cid ?? view.pages?.[0]?.cid
  if (!cid) throw new Error('这个视频没有可播的分P')

  // fnval=1 要的是 durl（mp4 整段/分段），不登录也能拿到 360P/720P，
  // 比 DASH（要拼音视频轨）省事得多。
  const res = await fetchJson<ApiResp<{
    quality: number
    format: string
    durl?: Array<{ url: string }>
  }>>(
    `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=80&fnval=1&fnver=0&fourk=1`,
    { header: HEADER, timeout: 15000 }
  )
  if (res.code !== 0 || !res.data) throw new Error(res.message || 'B站没有给播放地址')
  const url = res.data.durl?.[0]?.url
  if (!url) throw new Error('B站返回的播放地址是空的')
  return {
    url,
    quality: res.data.quality,
    format: res.data.format,
    expiresIn: 2 * 60 * 60 * 1000
  }
}
