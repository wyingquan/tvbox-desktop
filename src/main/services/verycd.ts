import type { VerycdItem, VerycdPage } from '@shared/types'
import { request, fetchText } from './http'
import { readStore, writeStore } from './store'

/**
 * VeryCD（电驴大全）：站点现在只剩频道页可抓，每个频道三页、每页三十来条，
 * 排序就是站内的更新顺序，正好当“最近更新”用。
 *
 * 站点前面挂的是阿里云 WAF，短时间连发几个请求就会整站回 405，
 * 所以要：先取一次首页拿 cookie → 请求之间留足间隔 → 失败退避重试。
 */

const GAP = 5000
/** 撞上 WAF 之后这段时间内不再发请求，先把缓存顶上 */
const BLOCK_MS = 8 * 60 * 1000
const TTL = 6 * 60 * 60 * 1000
const STALE = 3 * 24 * 60 * 60 * 1000
const CACHE_STORE = 'verycd-cache'
// www 子域被 WAF 盯得很紧（动不动 405），无 www 的入口反而正常
const BASE = 'https://verycd.com'

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export const VERYCD_CHANNELS: Array<{ key: string; label: string }> = [
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '电视剧' },
  { key: 'cartoon', label: '动漫' },
  { key: 'zongyi', label: '综艺' }
]

let cookie = ''
let cookieAt = 0
let blockedUntil = 0
let lastAt = 0
let memory: Record<string, { at: number; page: VerycdPage }> | null = null
let diskReady = false
const inflight = new Map<string, Promise<VerycdPage>>()
let onUpdate: ((page: VerycdPage) => void) | null = null
/** >0 时压住「单页」推送：整频道合并期间别拿半页结果去覆盖列表 */
let suppressPush = 0

export function onVerycdDataUpdate(cb: (page: VerycdPage) => void): void {
  onUpdate = cb
}

export function clearVerycdCache(): void {
  memory = {}
  writeStore(CACHE_STORE, {})
}

async function hydrate(): Promise<void> {
  if (diskReady) return
  diskReady = true
  const saved = await readStore<{ entries?: Record<string, { at: number; page: VerycdPage }> }>(
    CACHE_STORE,
    {}
  )
  memory = saved.entries ?? {}
}

function persist(): void {
  if (!memory) return
  const keys = Object.keys(memory).sort((a, b) => memory![b].at - memory![a].at)
  const trimmed: typeof memory = {}
  for (const k of keys.slice(0, 24)) trimmed[k] = memory[k]
  memory = trimmed
  writeStore(CACHE_STORE, { entries: memory })
}

async function throttle(): Promise<void> {
  const wait = GAP - (Date.now() - lastAt)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  lastAt = Date.now()
}

/** WAF 的 cookie（acw_tc 之类）拿一次能用一阵子 */
async function ensureCookie(force = false): Promise<void> {
  if (!force && cookie && Date.now() - cookieAt < 30 * 60 * 1000) return
  try {
    const res = await request(`${BASE}/`, {
      timeout: 20,
      header: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' }
    })
    const raw = res.headers['set-cookie']
    if (raw) {
      cookie = raw
        .split(/,(?=[^;]+?=)/)
        .map((part) => part.split(';')[0].trim())
        .filter(Boolean)
        .join('; ')
    }
    cookieAt = Date.now()
  } catch {
    cookieAt = Date.now()
  }
}

async function fetchOnce(url: string): Promise<string> {
  await throttle()
  const html = await fetchText(url, {
    timeout: 22,
    header: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Referer: `${BASE}/`,
      ...(cookie ? { Cookie: cookie } : {})
    }
  })
  if (!html.includes('entry_cover') && !html.includes('class="bio"')) {
    throw new Error('HTTP 405 Not Allowed')
  }
  return html
}

/**
 * VeryCD 前面是阿里云 WAF：短时间连发几个请求就整站 405，而且会连累同一出口 IP 一段时间。
 * 所以这里宁可慢：一次一页、请求间隔 5 秒；真撞上了就记下解禁时间，期间只读缓存。
 */
async function getHtml(url: string): Promise<string> {
  if (Date.now() < blockedUntil) {
    const mins = Math.ceil((blockedUntil - Date.now()) / 60000)
    throw new Error(`VeryCD 正在限流（约 ${mins} 分钟后恢复），先看已缓存的内容`)
  }
  try {
    return await fetchOnce(url)
  } catch (err) {
    const msg = (err as Error).message
    if (!/405/.test(msg)) {
      await new Promise((r) => setTimeout(r, 4000))
      return fetchOnce(url)
    }
    // 405：拿一次首页 cookie 再试最后一次，仍然不行就进入冷却
    blockedUntil = Date.now() + BLOCK_MS
    await ensureCookie(true)
    try {
      await new Promise((r) => setTimeout(r, 8000))
      return await fetchOnce(url)
    } catch {
      throw new Error('VeryCD 触发了站点限流，已进入冷却，稍后自动重试')
    }
  }
}

function parseItems(html: string): VerycdItem[] {
  const start = html.indexOf('entry_cover_list')
  if (start < 0) return []

  // 站点 HTML 不严格：第三页有没闭合的 <li>，按标签切会把整列吞成一块，
  // 所以改成直接扫 /entries/ 的链接，再各自往后 2KB 里找封面、评分、主演。
  // 列表到右侧栏 <div class="rightDiv"> 为止；不切到这里会把「今日热门」等侧栏也算进来
  const cut = html.indexOf('<div class="rightDiv"', start)
  const region = html.slice(start, cut > start ? cut : undefined)
  const out: VerycdItem[] = []
  const seen = new Set<string>()
  const re = /href="\/entries\/(\d+)\/"[^>]*?title="([^"]*)"/g
  let m: RegExpExecArray | null

  while ((m = re.exec(region))) {
    const id = m[1]
    if (seen.has(id)) continue
    seen.add(id)

    const title = m[2]
      .replace(/^《/, '')
      .replace(/》$/, '')
      .trim()
    if (!title) continue

    const win = region.slice(m.index, m.index + 2000)
    const cover = /class="cover_img"[^>]*src="([^"]+)"/.exec(win)?.[1]
    const score = /class="num nohilite">([\d.]+)</.exec(win)?.[1]
    const bioAt = win.indexOf('class="bio"')
    const actors =
      bioAt >= 0 ? /<span>([^<]{2,60})<\/span>/.exec(win.slice(bioAt))?.[1]?.trim() : undefined

    out.push({
      id,
      title,
      cover: cover ? cover.replace(/^http:/, 'https:').replace('(120x170)', '(240x340)') : undefined,
      score: score && score !== '0' ? score : undefined,
      meta: actors || undefined,
      url: `${BASE}/entries/${id}/`
    })
  }
  return out
}

function parsePages(html: string, channel: string): number {
  const re = new RegExp(`/base/${channel}/page(\\d+)`, 'g')
  let max = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > max) max = n
  }
  return max
}

async function fetchPage(channel: string, page: number): Promise<VerycdPage> {
  const url = page <= 1 ? `${BASE}/base/${channel}/` : `${BASE}/base/${channel}/page${page}`
  const html = await getHtml(url)
  const items = parseItems(html)
  if (!items.length) throw new Error('VeryCD 这一页没解析出内容')
  return {
    updatedAt: Date.now(),
    channel,
    page,
    pages: Math.max(parsePages(html, channel), page),
    items
  }
}

export async function getVerycdPage(
  channel: string,
  page = 1,
  force = false
): Promise<VerycdPage> {
  await hydrate()
  const key = `${channel}|${page}`
  const hit = memory?.[key]

  if (!force && hit) {
    if (Date.now() - hit.at >= TTL) {
      void getVerycdPage(channel, page, true).catch(() => undefined)
    }
    return hit.page
  }

  const running = inflight.get(key)
  if (running) return running

  const task = fetchPage(channel, page)
    .then((data) => {
      if (!memory) memory = {}
      memory[key] = { at: Date.now(), page: data }
      persist()
      if (!suppressPush) onUpdate?.(data)
      return data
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
/**
 * 一次把整个频道抓完（3 页左右），合并成一份列表返回。
 *
 * 之前是翻到哪页抓哪页，用户看到的永远是 28 条，还得点「下一页」慢慢往后挪；
 * 但 VeryCD 每频道本来就只有三页，站内限流又要求请求间隔 5 秒——
 * 与其让用户一页页等，不如进频道时一次抓完合并缓存，十秒后整份列表都在手上，
 * 之后再进这个频道直接读缓存，翻多少都不用等。
 */
export async function getVerycdAll(channel: string, force = false): Promise<VerycdPage> {
  await hydrate()
  const key = `${channel}|all`
  const hit = memory?.[key]

  if (!force && hit) {
    if (Date.now() - hit.at >= TTL) {
      void getVerycdAll(channel, true).catch(() => undefined)
    }
    return hit.page
  }

  const running = inflight.get(key)
  if (running) return running

  const task = (async () => {
    suppressPush += 1
    try {
    const first = await getVerycdPage(channel, 1, force)
    // 站点最多就三页，给个上限防止解析到奇怪的页码时狂抓
    const total = Math.min(Math.max(first.pages, 1), 6)
    const items = [...first.items]
    const seen = new Set(items.map((it) => it.id))
    let partial = false

    for (let p = 2; p <= total; p += 1) {
      try {
        const page = await getVerycdPage(channel, p, force)
        for (const it of page.items) {
          if (seen.has(it.id)) continue
          seen.add(it.id)
          items.push(it)
        }
      } catch {
        // 某一页撞上限流就收手，已经拿到的照样给用户看
        partial = true
        break
      }
    }

    const data: VerycdPage = {
      updatedAt: Date.now(),
      channel,
      page: 1,
      pages: total,
      items,
      partial
    }
    if (!memory) memory = {}
    memory[key] = { at: Date.now(), page: data }
    persist()
    onUpdate?.(data)
    return data
    } finally {
      suppressPush -= 1
    }
  })()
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
