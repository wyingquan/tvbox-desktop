import { fetchJson, fetchText } from './http'
import { searchableSites } from './search'
import { readStore, writeStore } from './store'

/**
 * 80 后专题的海报：按片名去豆瓣的搜索建议接口找封面。
 *
 * 用 `movie.douban.com/j/subject_suggest?q=`（不需要登录，只要一个 bid cookie），
 * 返回里就带 `img` 缩略图和条目年份。豆瓣图床要 Referer，这一步在会话层已经补过了。
 *
 * 一次请求一部，按批并发；结果落盘缓存 30 天，第二次进页面基本是秒出。
 */

const STORE = 'nostalgia-poster-cache'
const TTL = 30 * 24 * 60 * 60 * 1000
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface CacheEntry {
  img?: string
  doubanTitle?: string
  doubanYear?: string
  at: number
}

type Cache = Record<string, CacheEntry>

interface SuggestItem {
  title?: string
  year?: string
  img?: string
  type?: string
}

let memory: Cache | null = null
/** 豆瓣建议接口一被限流就是一整片空，连续空几次就先别问了，省得每部都等一次超时 */
let doubanFails = 0
let loading: Promise<Cache> | null = null

async function store(): Promise<Cache> {
  if (memory) return memory
  if (!loading) {
    loading = readStore<Cache>(STORE, {}).then((data) => {
      memory = data ?? {}
      return memory
    })
  }
  return loading
}

function bid(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let out = ''
  for (let i = 0; i < 11; i++) out += chars[Math.floor(Math.random() * chars.length)]
  return out
}

async function suggestOnce(name: string): Promise<SuggestItem[]> {
  const url = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(name)}`
  const list = await fetchJson<SuggestItem[]>(url, {
    timeout: 12000,
    header: {
      'User-Agent': UA,
      Referer: 'https://movie.douban.com/',
      Cookie: `bid=${bid()}`
    }
  })
  return Array.isArray(list) ? list : []
}

/** 豆瓣偶尔返回空数组（限流），退避后再问，最多三轮；连续的两次空才算真的挂了 */
async function suggest(name: string): Promise<SuggestItem[]> {
  const waits = [0, 2500, 6000]
  for (let i = 0; i < waits.length; i++) {
    if (waits[i]) await new Promise((r) => setTimeout(r, waits[i]))
    try {
      const list = await suggestOnce(name)
      if (list.length) return list
    } catch {
      /* 超时就当空，继续退避 */
    }
  }
  return []
}

/**
 * 在候选里挑最像的那条：先要名字完全一致；再退到「包含」并且年份接近。
 * 名字对不上、年份也差很多的（比如同名的新剧）一律不要，宁可没图也不放错图。
 */
function pick(name: string, list: SuggestItem[], year?: number): SuggestItem | null {
  const withImg = list.filter((x) => x.img)
  if (!withImg.length) return null
  const norm = (s?: string): string => (s ?? '').replace(/[\s·:：,，.。!！?？\-—（）()]/g, '')
  const target = norm(name)
  const near = (x: SuggestItem): boolean => {
    if (!year) return true
    const y = Number((x.year ?? '').slice(0, 4))
    return !y || Math.abs(y - year) <= 3
  }
  const exact = withImg.find((x) => norm(x.title) === target && near(x))
  if (exact) return exact
  const partial = withImg.find(
    (x) => near(x) && (norm(x.title).includes(target) || target.includes(norm(x.title)))
  )
  return partial ?? null
}

/**
 * 豆瓣建议接口被限流时就退到本站片源：采集站的 vod_pic 基本都是豆瓣封面，
 * 命中一次就够用，比拿不到图强。
 */
// 实测速度：ffzy / sdzy 最快，mdzy / wujin 经常超时，放最后
const FALLBACK_SITES = ['ffzy', 'sdzy', 'hnzy', 'mdzy', 'wujin']

function cleanPic(url?: string): string {
  return (url ?? '').replace(/#.*$/, '').replace(/^http:/, 'https:')
}

function normTitle(s?: string): string {
  return (s ?? '')
    .replace(/[\s·:：,，.。!！?？\-—（）()【】\[\]]/g, '')
    .replace(/第[一二三四五六七八九十\d]+季/g, '')
    .toLowerCase()
}

interface SiteVod {
  vod_name?: string
  vod_pic?: string
  vod_year?: string | number
}

async function fromSites(name: string, year?: number): Promise<string> {
  try {
    const sites = await searchableSites()
    const picks = FALLBACK_SITES.map((key) => sites.find((s) => s.key === key)).filter(Boolean)
    for (const site of picks.slice(0, 3)) {
      const api = (site as { api?: string }).api ?? ''
      if (!/^https?:\/\//.test(api)) continue
      try {
        // 直连采集站搜索，6 秒超时：比走完整站点解析快，也不至于把整批拖死
        const url = `${api}${api.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(name)}`
        const data = await fetchJson<{ list?: SiteVod[] }>(url, { timeout: 6000 })
        const all = (data?.list ?? []).filter((v) => v.vod_pic)
        // 同名不同版（比如《出租车司机》：1976 斯科塞斯 / 2017 韩国）靠年份卡掉旧的
        const list = year ? all.filter((v) => String(v.vod_year ?? '').startsWith(String(year))) : all
        if (!list.length) continue
        const hit =
          list.find((v) => v.vod_pic && normTitle(v.vod_name) === normTitle(name)) ??
          list.find(
            (v) =>
              v.vod_pic &&
              normTitle(v.vod_name).includes(normTitle(name)) &&
              normTitle(v.vod_name).length <= normTitle(name).length + 6
          )
        const pic = cleanPic(hit?.vod_pic)
        if (pic) return pic
      } catch {
        /* 这个站不通就换下一个 */
      }
    }
  } catch {
    /* 站点列表都拿不到就放弃 */
  }
  return ''
}


/** 豆瓣移动端搜索（rexxar）：网页版 suggest 接口常被 IP 限流，这个还通 */
interface RexxarItem {
  target?: { title?: string; cover_url?: string; card_subtitle?: string }
}

/** 把带签名的 cover_url 换成稳定的公开海报地址（拿 photo id 拼，不带过期 sign） */
function stableCover(url?: string): string {
  const raw = (url ?? '').replace(/^http:/, 'https:')
  const m = /public\/(p\d+)\.(?:jpg|jpeg|webp|png)/i.exec(raw)
  if (m) return `https://img3.doubanio.com/view/photo/s_ratio_poster/public/${m[1]}.jpg`
  return ''
}

async function fromRexxar(name: string): Promise<string> {
  const url =
    'https://m.douban.com/rexxar/api/v2/search/subjects?q=' + encodeURIComponent(name) + '&type=movie'
  const data = await fetchJson<{ subjects?: { items?: RexxarItem[] } }>(url, {
    timeout: 12000,
    header: { 'User-Agent': UA, Referer: 'https://m.douban.com/' }
  })
  const items = (data?.subjects?.items ?? []).map((x) => x.target ?? {}).filter((t) => t.title)
  const norm = (s?: string): string => (s ?? '').replace(/[\s·:：,，.。!！?？\-—（）()]/g, '')
  const target = norm(name)
  const exact = items.filter((t) => norm(t.title) === target)
  if (!exact.length) return ''
  // 同名条目里优先动画分类，其次取第一个有封面的
  const anime = exact.find((t) => /动画/.test(t.card_subtitle ?? '') && stableCover(t.cover_url))
  const any = exact.find((t) => stableCover(t.cover_url))
  return stableCover((anime ?? any)?.cover_url)
}


/** 360 图片搜索：返回里有标题、原图地址和宽高，能按「片名相关 + 竖版」挑，比盲取第一张准得多 */
interface So360Item {
  title?: string
  img?: string
  width?: string
  height?: string
  site?: string
}

async function from360(name: string, year?: number, anime = true): Promise<string> {
  const kind = anime ? '动画' : '电影'
  const queries = year ? [`${name} ${year} ${kind} 海报`, `${name} ${kind} 海报`] : [`${name} ${kind} 海报`]
  const norm = (s?: string): string => (s ?? '').replace(/[\s·:：,，.。!！?？\-—（）()《》]/g, '')
  const target = norm(name)
  for (const q of queries) {
    try {
      const url =
        'https://image.so.com/j?q=' + encodeURIComponent(q) + '&pn=0&rn=24&src=srp'
      const data = await fetchJson<{ list?: So360Item[] }>(url, {
        timeout: 12000,
        header: {
          'User-Agent': UA,
          Referer: 'https://image.so.com/',
          Accept: 'application/json, text/plain, */*'
        }
      })
      let best: { score: number; url: string } | null = null
      for (const item of data?.list ?? []) {
        const pic = cleanPic(item.img)
        if (!/^https?:\/\//.test(pic)) continue
        if (!/\.(jpg|jpeg|png|webp)/i.test(pic)) continue
        const title = norm(item.title)
        let score = 0
        if (title.includes(target)) score += 4
        if (/海报/.test(item.title ?? '')) score += 3
        if (anime) {
          if (/动画|动漫|剧场版|剧照/.test(item.title ?? '')) score += 2
        } else if (/动画|动漫|剧场版/.test(item.title ?? '')) {
          score -= 3 // 真人片别拿动画截图顶上
        }
        if (/壁纸|表情|素材|矢量|logo|头像/i.test(item.title ?? '')) score -= 4
        const w = Number(item.width ?? 0)
        const h = Number(item.height ?? 0)
        if (w && h) {
          const ratio = h / w
          if (ratio >= 1.25 && ratio <= 1.75) score += 3 // 竖版海报
          else if (ratio >= 1.1) score += 1
          else if (ratio < 0.8) score -= 1 // 横版多半是新闻配图
        }
        if (score > (best?.score ?? -99)) best = { score, url: pic }
      }
      if (best && best.score >= 4) return best.url
    } catch {
      /* 换下一个查询词 */
    }
  }
  return ''
}

/**
 * 最后一道兜底：Bing 图片搜索公开结果页（/images/async 里的 murl 原图地址）。
 * 一些老动画豆瓣根本没有条目，这里基本都能搜到剧照 / 海报。
 */
async function fromBing(name: string, year?: number, anime = true): Promise<string> {
  const y = year ? `${year} ` : ''
  const kind = anime ? '动画' : '电影'
  const variants = [`"${name}" ${y}${kind} 海报`, `${name} ${y}${kind} 剧照`]
  for (const q of variants) {
    try {
      const url =
        'https://www.bing.com/images/async?q=' +
        encodeURIComponent(q) +
        '&first=1&count=12&mkt=zh-CN&adlt=off'
      const html = await fetchText(url, {
        timeout: 15000,
        header: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }
      })
      const re = /murl&quot;:&quot;(.*?)&quot;/g
      let m: RegExpExecArray | null
      while ((m = re.exec(html))) {
        const u = m[1].replace(/\\u002f/g, '/').replace(/&amp;/g, '&')
        if (!/^https?:\/\//.test(u)) continue
        if (!/\.(jpg|jpeg|png|webp)/i.test(u)) continue
        if (/logo|icon|sprite|emoji|banner/i.test(u)) continue
        return cleanPic(u)
      }
    } catch {
      /* 换个词再试，或直接放弃 */
    }
  }
  return ''
}


/**
 * 判定一张图是不是「假海报」。
 *
 * 采集站对没有封面的条目会返回站内那张爆米花占位图（300×420 的 PNG，只有六七 KB），
 * 光看 HTTP 200 会被骗，于是把这类小 PNG 和死活拉不到的地址都判为无效，继续换下一个源。
 */
async function looksLikePlaceholder(url: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return true
  try {
    const origin = new URL(url).origin
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: origin + '/', Accept: 'image/*,*/*;q=0.8' },
      signal: AbortSignal.timeout(8000)
    })
    if (!res.ok) return true
    const ct = (res.headers.get('content-type') ?? '').toLowerCase()
    if (!ct.startsWith('image/')) return true
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) return true
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    if (isPng && buf.length < 12 * 1024) return true // 爆米花占位图
    return false
  } catch {
    return true
  }
}

/** 维基百科的原始海报（upload.wikimedia.org 直连，清晰且没有占位图） */
async function fromWiki(name: string, year?: number): Promise<string> {
  try {
    const search = `https://zh.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${encodeURIComponent(
      `${name} ${year ? `${year}年` : ''} 电影`
    )}`
    const j = await fetchJson<{ query?: { search?: Array<{ title: string }> } }>(search, { header: { 'User-Agent': UA } })
    const titles = (j.query?.search ?? []).map((x) => x.title).filter((t) => t.includes(name) && !/消歧义/.test(t))
    if (!titles.length) return ''
    const info = `https://zh.wikipedia.org/w/api.php?action=query&prop=pageimages&piprop=original&format=json&titles=${encodeURIComponent(
      titles[0]
    )}`
    const p = await fetchJson<{ query?: { pages?: Record<string, { original?: { source?: string } }> } }>(info, {
      header: { 'User-Agent': UA }
    })
    const pages = Object.values(p.query?.pages ?? {})
    const direct = pages[0]?.original?.source ?? ''
    if (direct) return direct

    // 很多影片条目用的是非自由版权的 infobox 海报，pageimages 拿不到，改从条目图片里挑
    const imgs = await fetchJson<{ query?: { pages?: Record<string, { images?: Array<{ title: string }> }> } }>(
      `https://zh.wikipedia.org/w/api.php?action=query&prop=images&imlimit=30&format=json&titles=${encodeURIComponent(
        titles[0]
      )}`,
      { header: { 'User-Agent': UA } }
    )
    const files = Object.values(imgs.query?.pages ?? {})
      .flatMap((x) => x.images ?? [])
      .map((x) => x.title)
      .filter((t) => /\.(jpe?g|png|webp)$/i.test(t) && /poster|movie|film|海报/i.test(t))
    if (!files.length) return ''
    const info2 = await fetchJson<{
      query?: { pages?: Record<string, { imageinfo?: Array<{ url?: string }> }> }
    }>(
      `https://zh.wikipedia.org/w/api.php?action=query&prop=imageinfo&iiprop=url&format=json&titles=${encodeURIComponent(
        files[0]
      )}`,
      { header: { 'User-Agent': UA } }
    )
    const url = Object.values(info2.query?.pages ?? {})[0]?.imageinfo?.[0]?.url ?? ''
    return url.split('?')[0]
  } catch {
    return ''
  }
}

async function resolveOne(
  name: string,
  year: number | undefined,
  force = false,
  anime = true,
  query?: string
): Promise<string> {
  const q = query && query.trim() ? query.trim() : name
  const cache = await store()
  const hit = cache[name]
  if (!force && hit && Date.now() - hit.at < TTL) return hit.img ?? ''
  // force 时不走缓存（否则「抓取全部海报」永远只是把缓存读一遍，进度一闪而过）
  if (!force && hit?.img) return hit.img

  let img = ''
  const accept = async (u: string): Promise<string> => (u && !(await looksLikePlaceholder(u)) ? u : '')
  try {
    img = await accept(await fromRexxar(q))
    if (img) {
      cache[name] = { img, at: Date.now() }
      return img
    }
  } catch {
    /* 移动端接口也不通时再走下面的老路子 */
  }

  let doubanTitle: string | undefined
  let doubanYear: string | undefined
  try {
    if (doubanFails < 2) {
      const list = await suggest(q)
      if (!list.length) doubanFails += 1
      else doubanFails = 0
      const item = pick(q, list, year) ?? pick(name, list, year)
      img = await accept(cleanPic(item?.img))
      doubanTitle = item?.title
      doubanYear = item?.year
    }
    if (img) {
      cache[name] = { img, doubanTitle, doubanYear, at: Date.now() }
      return img
    }
  } catch {
    /* 豆瓣限流/超时：下面的备选继续试 */
  }

  // 本站片源里搜同名条目，vod_pic 基本都是豆瓣封面，比图片搜索准
  img = await accept(await fromSites(name, year))
  if (!img) img = await accept(await fromWiki(name, year))
  if (img) {
    cache[name] = { img, at: Date.now() }
    return img
  }

  img = await accept(await from360(q, year, anime))
  if (!img && q !== name) img = await accept(await from360(name, year, anime))
  if (img) {
    cache[name] = { img, at: Date.now() }
    return img
  }

  img = await accept(await fromBing(q, year, anime))
  if (!img && q !== name) img = await accept(await fromBing(name, year, anime))
  if (img) {
    cache[name] = { img, at: Date.now() }
    return img
  }

  // 两边都没拿到：记一条空结果，6 小时后允许重试，免得每次进页面都白打一轮
  cache[name] = { img: '', at: Date.now() - TTL + 6 * 60 * 60 * 1000 }
  return ''
}

/** 一批片名的海报，返回 { 片名: 海报地址 }，失败的不出现在结果里 */
export async function getNostalgiaPosters(
  input: Array<string | { name: string; year?: number; kind?: 'anime' | 'film'; query?: string }>,
  force = false
): Promise<Record<string, string>> {
  const items = input.map((x) => (typeof x === 'string' ? { name: x } : x))
  const names = items.map((x) => x.name)
  const yearOf = new Map(items.map((x) => [x.name, x.year]))
  const animeOf = new Map(items.map((x) => [x.name, (x.kind ?? 'anime') === 'anime']))
  const queryOf = new Map(items.map((x) => [x.name, x.query]))
  const cache = await store()
  const out: Record<string, string> = {}
  let dirty = false

  // 先吃缓存
  const todo: string[] = []
  for (const name of names) {
    const hit = cache[name]
    if (hit && (hit.img || (!force && Date.now() - hit.at < TTL))) {
      if (hit.img) out[name] = hit.img
      continue
    }
    // 已经有图的永远保留，force 也只补缺，不再覆盖
    if (hit?.img) {
      out[name] = hit.img
      continue
    }
    todo.push(name)
  }

  // 再补网络：并发 5，一批最多 20 个（豆瓣这个接口比较宽松，别一次打太狠）
  const queue = todo.slice(0, force ? 40 : 20)
  let cursor = 0
  const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
    while (cursor < queue.length) {
      const name = queue[cursor++]
      const img = await resolveOne(name, yearOf.get(name), force, animeOf.get(name) ?? true, queryOf.get(name))
      await new Promise((r) => setTimeout(r, 700))
      if (img) out[name] = img
      dirty = true
    }
  })
  await Promise.all(workers)

  if (dirty || todo.length) {
    writeStore(STORE, cache)
  }
  return out
}

/** 还有多少条没有缓存（用来让前端知道要不要继续要下一批） */
export async function countMissingPosters(names: string[]): Promise<number> {
  const cache = await store()
  return names.filter((n) => {
    const hit = cache[n]
    return !(hit && Date.now() - hit.at < TTL && hit.img)
  }).length
}