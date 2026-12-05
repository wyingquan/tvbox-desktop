import { fetchText } from './http'
import { readStore, writeStore } from './store'

/**
 * 演员写真 / 剧照。
 *
 * 本站片源只给作品海报，演员本人没有图；改用 Bing 图片搜索的公开结果页
 * （/images/async 返回的 HTML 里带 murl 原图地址），每人取前几张当写真 / 剧照。
 * 只存地址不下载文件，界面用 <img referrerPolicy="no-referrer"> 直接加载，
 * 避免图片站的热链校验。
 */

const STORE = 'actor-photo-cache'
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const WANT = 4
const TTL = 30 * 24 * 60 * 60 * 1000

interface PhotoEntry {
  at: number
  photos: string[]
}

let map: Record<string, PhotoEntry> | null = null
let loaded = false

async function hydrate(): Promise<void> {
  if (loaded) return
  loaded = true
  const saved = await readStore<{ map?: Record<string, PhotoEntry> }>(STORE, {})
  map = saved.map ?? {}
}

function persist(): void {
  if (!map) return
  writeStore(STORE, { map })
}

/** 明显不是人像的图（表情包、logo、尺寸太小的缩略图）先剔掉 */
function looksOk(url: string): boolean {
  if (!/^https?:\/\//.test(url)) return false
  if (!/\.(jpg|jpeg|png|webp)/i.test(url)) return false
  if (/logo|icon|banner|sprite|emoji/i.test(url)) return false
  return true
}

async function searchOnce(query: string): Promise<string[]> {
  const url =
    'https://www.bing.com/images/async?q=' +
    encodeURIComponent(query) +
    '&first=1&count=18&mkt=zh-CN&adlt=off'
  const html = await fetchText(url, {
    timeout: 15,
    header: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }
  })
  const found: string[] = []
  const re = /murl&quot;:&quot;(.*?)&quot;/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const u = m[1].replace(/\\u002f/g, '/').replace(/&amp;/g, '&')
    if (looksOk(u) && !found.includes(u)) found.push(u)
    if (found.length >= WANT * 3) break
  }
  return found
}

/** 取某位演员的写真 / 剧照，先写真再剧照，凑够 WANT 张 */
export async function getActorPhotos(name: string, force = false): Promise<string[]> {
  await hydrate()
  const hit = map?.[name]
  if (!force && hit && Date.now() - hit.at < TTL) return hit.photos

  const photos: string[] = []
  for (const query of [`${name} 演员 写真`, `${name} 剧照`]) {
    try {
      const list = await searchOnce(query)
      for (const u of list) {
        if (photos.length >= WANT) break
        if (!photos.includes(u)) photos.push(u)
      }
    } catch {
      // 一个词拿不到就换下一个
    }
    if (photos.length >= WANT) break
  }

  map = { ...(map ?? {}), [name]: { at: Date.now(), photos } }
  persist()
  return photos
}

export function clearActorPhotos(): void {
  map = {}
  writeStore(STORE, {})
}

export function hasPhotos(name: string): boolean {
  const hit = map?.[name]
  return !!hit && hit.photos.length > 0 && Date.now() - hit.at < TTL
}
