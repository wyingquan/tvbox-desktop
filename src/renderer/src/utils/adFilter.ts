import Hls from 'hls.js'
import { FragmentPrefetcher, makeHitStats } from '@/utils/prefetch'

/**
 * 插播广告过滤。
 *
 * 采集站的片子里，博彩 / 引流广告不是单独一个广告片，而是**塞进正片 m3u8 的中间**：
 * 子清单里看起来是一串
 *
 *   ...正片段(358s) | #EXT-X-DISCONTINUITY | 5 片(19.6s) | #EXT-X-DISCONTINUITY | 正片段(1319s)...
 *
 * 广告段由另一个转码器产出，特征很明显：
 *   1. 整组只有 15–40 秒，而前后正片组都是几分钟到二十几分钟；
 *   2. 组内每片时长几乎不重复（4.866667 / 3.333333 / 5.6 / 2.866667），
 *      正片组则是 4.000 / 2.400 这种反复出现的切片；
 *   3. 博彩站还会把广告挂在 /gg/ /ad/ /bet/ 这类路径上。
 *
 * 所以按「不连续点分组 → 找又短又杂的组 → 整组删掉」处理。整组删除最干净：
 * 组与组之间本来就靠 #EXT-X-DISCONTINUITY 分隔，删掉一组后时间轴直接接上，
 * 不会留下空洞，也不用改写 #EXT-X-MEDIA-SEQUENCE。
 *
 * 只处理点播（带 #EXT-X-ENDLIST）：直播清单是滚动的，删段会让播放器算错时间轴。
 */

/**
 * 哪些请求算「清单」。
 *
 * 踩过的坑：hls.js 的 context.type 里主清单是 'manifest'，而多码率子清单是 'level'
 * （不是 'manifest'）。只认 'manifest' 会恰好漏掉真正夹着广告的那一层。
 */
const PLAYLIST_CONTEXTS = new Set(['manifest', 'level', 'audioTrack', 'subtitleTrack'])

function isPlaylistContext(type: string | undefined): boolean {
  return Boolean(type && PLAYLIST_CONTEXTS.has(type))
}

/** 分片请求的 context.type：点播实测是 'media-fragment'，旧版 SDK 用 'fragment' */
const FRAGMENT_CONTEXTS = new Set(['media-fragment', 'fragment'])

function isFragmentContext(type: string | undefined): boolean {
  return Boolean(type && FRAGMENT_CONTEXTS.has(type))
}

/** 从 media playlist 里抽出分片地址（按 baseUrl 补成绝对地址） */
function parseSegmentUrls(text: string, baseUrl: string): string[] {
  const out: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    try {
      out.push(new URL(line, baseUrl).href)
    } catch {
      out.push(line)
    }
  }
  return out
}

/** URL 里出现这些独立路径段，基本就是广告位 */
const URL_HINT = /(?:^|[/._-])(ad|ads|adv|advert|adverts|gg|bet|bets|casino|poker|promo|sponsor)(?:[/._-]|$)/i

/** 短于这个秒数的组才可能是广告 */
const AD_MAX_SECONDS = 75
/** 相邻组得有这么长，才说明它是正片而不是短片本身 */
const NEIGHBOR_MIN_SECONDS = 120
/** 组内片数上限，广告组通常只有几片 */
const AD_MAX_SEGMENTS = 24
/** 组内时长互不相同的比例，正片反复用同一批切片时长，广告几乎每片都不一样 */
const AD_DISTINCT_RATIO = 0.6

export interface AdStripResult {
  text: string
  /** 删掉的段组数 */
  removedGroups: number
  /** 删掉的总时长（秒） */
  removedSeconds: number
  /** 每段广告在原时间轴上的起点，排查时用 */
  cuts: Array<{ at: number; seconds: number; segments: number }>
}

interface Segment {
  duration: number
  uri: string
}

interface Group {
  /** 组内所有原始行（含开头的 #EXT-X-DISCONTINUITY） */
  lines: string[]
  segments: Segment[]
  seconds: number
}

function isMasterPlaylist(text: string): boolean {
  return /#EXT-X-STREAM-INF/i.test(text) && !/#EXTINF:/i.test(text)
}

function parseDuration(line: string): number {
  const m = /^#EXTINF:\s*([\d.]+)/i.exec(line)
  return m ? Number(m[1]) || 0 : 0
}

/** 把一个 media playlist 拆成 header + 若干组 + 尾部标记 */
function splitGroups(lines: string[]): { header: string[]; groups: Group[]; footer: string[] } {
  const header: string[] = []
  const groups: Group[] = []
  const footer: string[] = []
  let current: Group | null = null
  let pendingDuration = 0

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      current = { lines: [raw], segments: [], seconds: 0 }
      groups.push(current)
      pendingDuration = 0
      continue
    }
    if (line.startsWith('#EXT-X-ENDLIST') || line.startsWith('#EXT-X-I-FRAMES-ONLY')) {
      footer.push(raw)
      continue
    }
    if (line.startsWith('#EXTINF:')) {
      pendingDuration = parseDuration(line)
      if (current) current.lines.push(raw)
      else header.push(raw)
      continue
    }
    if (line.startsWith('#')) {
      if (current) current.lines.push(raw)
      else header.push(raw)
      continue
    }
    // 分片 URI
    if (current) {
      current.lines.push(raw)
      current.segments.push({ duration: pendingDuration, uri: line })
      current.seconds += pendingDuration
    } else {
      // 第一组之前就有分片：清单没按不连续点分组，原样留在 header 里
      header.push(raw)
    }
    pendingDuration = 0
  }
  return { header, groups, footer }
}

function looksLikeAd(group: Group, prev: Group | undefined, next: Group | undefined): boolean {
  if (!group.segments.length) return false
  if (group.segments.length > AD_MAX_SEGMENTS) return false
  if (group.seconds > AD_MAX_SECONDS || group.seconds < 3) return false
  // 相邻至少有一边是明显的正片长组
  const longNeighbor =
    (prev?.seconds ?? 0) >= NEIGHBOR_MIN_SECONDS || (next?.seconds ?? 0) >= NEIGHBOR_MIN_SECONDS
  if (!longNeighbor) return false

  const hintHit = group.segments.some((s) => URL_HINT.test(s.uri))
  const durations = group.segments.map((s) => s.duration.toFixed(3))
  const distinct = new Set(durations).size / durations.length
  return hintHit || distinct >= AD_DISTINCT_RATIO
}

/** 主清单：把命中广告关键词的 variant 摘掉（博彩站会混一条纯广告的子流进来） */
function stripMaster(text: string): AdStripResult | null {
  const lines = text.split(/\r?\n/)
  const kept: string[] = []
  let removed = 0
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      // 下一个非注释行是变体 URI
      let j = i + 1
      while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j += 1
      const uri = (lines[j] ?? '').trim()
      if (uri && URL_HINT.test(uri)) {
        removed += 1
        i = j // 连同 URI 一起跳过
        continue
      }
    }
    kept.push(line)
  }
  if (!removed) return null
  return { text: kept.join('\n'), removedGroups: removed, removedSeconds: 0, cuts: [] }
}

/**
 * 过滤清单里的插播广告。
 * 返回 null 表示「没动过」，调用方直接用原始文本即可。
 */
export function stripAds(text: string, baseUri = ''): AdStripResult | null {
  if (!text || !text.includes('#EXTM3U')) return null
  if (isMasterPlaylist(text)) return stripMaster(text)
  // 直播清单会持续刷新，删段会打乱时间轴，直接放行
  if (!/#EXT-X-ENDLIST/i.test(text)) return null

  const { header, groups, footer } = splitGroups(text.split(/\r?\n/))
  if (groups.length < 3) return null

  const cuts: AdStripResult['cuts'] = []
  const keptGroups: Group[] = []
  let timeline = 0

  groups.forEach((group, index) => {
    const prev = groups[index - 1]
    const next = groups[index + 1]
    const isFirst = index === 0
    const isLast = index === groups.length - 1
    // 首尾组不删：可能是片头或片尾，删错了整集开头就没了
    if (!isFirst && !isLast && looksLikeAd(group, prev, next)) {
      cuts.push({
        at: Math.round(timeline),
        seconds: Math.round(group.seconds),
        segments: group.segments.length
      })
      timeline += group.seconds
      return
    }
    keptGroups.push(group)
    timeline += group.seconds
  })

  if (!cuts.length) return null

  const removedSeconds = cuts.reduce((sum, c) => sum + c.seconds, 0)
  const out = [...header]
  for (const group of keptGroups) out.push(...group.lines)
  out.push(...footer)
  return { text: out.join('\n'), removedGroups: cuts.length, removedSeconds, cuts }
}

export interface StreamLoaderOptions {
  /** 分片请求带的 Referer */
  referer?: string
  /** 是否摘掉清单里插播的广告 */
  skipAds?: boolean
  /** 多连接并行预取器；不传就退化成普通加载 */
  prefetcher?: FragmentPrefetcher
  /** 摘掉广告后的回调 */
  onStripped?: (result: AdStripResult) => void
}

/**
 * 包一层 hls.js 的 loader，做两件事：
 *   1. 清单响应落地前过一遍广告过滤（manifest / level 两种 context）；
 *   2. 分片请求先问预取器，命中内存就直接回调，不走单连接限速的 CDN。
 *
 * 任何异常都吞掉并回退到 hls.js 自己的加载路径——加速 / 去广告都不能
 * 变成「放不出来」的理由。
 */
export function makeStreamLoader(opts: StreamLoaderOptions): typeof Hls.DefaultConfig.loader {
  interface LoaderCtx {
    type?: string
    url?: string
    rangeStart?: number
    rangeEnd?: number
  }
  interface LoaderResp {
    data?: unknown
    url?: string
  }
  interface LoaderCbs {
    onSuccess: (response: LoaderResp, stats: unknown, context: unknown, xhr?: unknown) => void
  }
  interface LoaderImpl {
    load(context: LoaderCtx, config: unknown, callbacks: LoaderCbs): void
  }

  type LoaderBase = new (config: unknown) => LoaderImpl
  const Base = Hls.DefaultConfig.loader as unknown as LoaderBase

  // 同一份清单 hls.js 会重复加载，重复 setPlaylist 会把已经下好的分片清空
  let lastPlaylistKey = ''

  class StreamLoader extends Base {
    load(context: LoaderCtx, config: unknown, callbacks: LoaderCbs): void {
      const prefetcher = opts.prefetcher

      // ① 分片：先看预取器里有没有
      if (
        prefetcher &&
        isFragmentContext(context.type) &&
        context.rangeStart === undefined &&
        context.url
      ) {
        const hit = prefetcher.take(context.url)
        if (hit) {
          hit
            .then((data) => {
              const response = { url: context.url, data }
              const stats = makeHitStats(data.byteLength)
              // hls.js 会拿 networkDetails 读响应头（点播基本用不到），给个最小替身
              const fakeXhr = {
                status: 200,
                response: data,
                responseURL: context.url,
                getResponseHeader: (): null => null
              }
              callbacks.onSuccess(response, stats, context, fakeXhr)
            })
            .catch(() => {
              // 预取失败（超时 / 404）：老老实实自己再拉一次
              super.load(context, config, callbacks)
            })
          return
        }
      }

      // ② 普通路径：清单响应顺手过滤广告 + 喂预取器
      const original = callbacks.onSuccess
      callbacks.onSuccess = (response, stats, ctx, xhr): void => {
        try {
          const data = response?.data
          if (isPlaylistContext(context.type) && typeof data === 'string' && data.includes('#EXTM3U')) {
            let text = data as string

            if (opts.skipAds) {
              const stripped = stripAds(text, context.url ?? '')
              if (stripped && stripped.removedGroups > 0) {
                text = stripped.text
                response.data = text
                opts.onStripped?.(stripped)
              }
            }

            // 只有 media playlist 才有分片列表
            if (prefetcher && /#EXTINF:/i.test(text)) {
              const urls = parseSegmentUrls(text, context.url ?? '')
              const key = `${context.url ?? ''}|${urls.length}|${urls[0] ?? ''}|${urls[urls.length - 1] ?? ''}`
              if (urls.length && key !== lastPlaylistKey) {
                lastPlaylistKey = key
                prefetcher.setPlaylist(urls, urls[0])
              }
            }
          }
        } catch {
          /* 过滤 / 预取失败就当没做 */
        }
        original(response, stats, ctx, xhr)
      }
      super.load(context, config, callbacks)
    }
  }

  return StreamLoader as unknown as typeof Hls.DefaultConfig.loader
}