/**
 * 分片并行预取。
 *
 * 为什么要这个东西：不少国内采集 CDN 对**单条 TCP 连接**限速，实测某个源
 * 单连接只有 0.45 MB/s，同一批分片开 6 路并发能到 2.48 MB/s（5.5 倍）。
 * 而片源码率 3000k ≈ 0.375 MB/s，单连接只比码率高 20%，抖一下就断粮，
 * 表现就是「放两秒转三秒」。手机上的 ExoPlayer / AVPlayer 天然会并行预取
 * 后续分片，所以同一个地址在手机上明显更顺。
 *
 * hls.js 的点播是一条一条串行拉分片的（并发只用于 LLM 低延迟那套），
 * 所以这里在它外面挂一个预取器：清单解析出来后，用几路并发把接下来的分片
 * 提前抓进内存，hls.js 真来要的时候直接命中内存，几乎瞬时返回。
 *
 * 全部是「尽力而为」：预取失败、超时、带 Range 的请求一律回退给 hls.js 自己拉，
 * 绝不能让加速手段把播放搞挂。
 */

export interface PrefetchOptions {
  /** 同时下载几路。CDN 一般按连接限速，4–6 是最划算的区间 */
  concurrency?: number
  /** 最多提前抓多少片，控制内存（每片 0.5–2MB） */
  ahead?: number
  /** 分片请求带的 Referer，和播放器那边保持一致 */
  referer?: string
}

interface Entry {
  promise: Promise<ArrayBuffer>
  data?: ArrayBuffer
}

export class FragmentPrefetcher {
  private urls: string[] = []
  private positions = new Map<string, number>()
  private entries = new Map<string, Entry>()
  private cursor = 0
  private inflight = 0
  private stopped = false
  private readonly concurrency: number
  private readonly ahead: number
  private readonly referer?: string

  /** 命中 / 未命中计数，用来在调试时确认这套东西真的在工作 */
  hits = 0
  misses = 0
  /** 已经预取完成的片数 */
  fetched = 0

  constructor(options: PrefetchOptions = {}) {
    this.concurrency = Math.max(1, Math.min(8, options.concurrency ?? 5))
    this.ahead = Math.max(1, Math.min(40, options.ahead ?? 12))
    this.referer = options.referer
  }

  /** 清单解析出来后喂进来；currentUrl 是即将起播的那一片 */
  setPlaylist(urls: string[], currentUrl?: string): void {
    this.urls = urls
    this.positions = new Map(urls.map((u, i) => [u, i]))
    this.entries.clear()
    this.inflight = 0
    this.stopped = false
    this.hits = 0
    this.misses = 0
    this.fetched = 0
    const start = currentUrl ? (this.positions.get(this.normalize(currentUrl)) ?? 0) : 0
    this.cursor = start
    this.pump()
  }

  /**
   * hls.js 来要某一片：命中就返回内存里的数据，没命中返回 undefined，
   * 由调用方回退到正常网络加载（同时把预取窗口挪到这一片附近）。
   */
  take(url: string): Promise<ArrayBuffer> | undefined {
    const key = this.normalize(url)
    const entry = this.entries.get(key)
    if (entry) {
      this.hits += 1
      this.moveTo(key)
      return entry.promise
    }
    this.misses += 1
    this.moveTo(key)
    return undefined
  }

  /** 播放推进到这里了，窗口跟着走，顺手回收播过的内存 */
  moveTo(url: string): void {
    const index = this.positions.get(this.normalize(url))
    if (index === undefined) return
    if (index > this.cursor) this.cursor = index
    this.trim(index)
    this.pump()
  }

  /** 离场时停掉，避免后台继续抓一堆用不上的分片 */
  stop(): void {
    this.stopped = true
    this.entries.clear()
    this.urls = []
  }

  private trim(index: number): void {
    // 只留「当前片之前 2 片」，其余已经播过的清掉
    for (let i = 0; i < index - 1; i += 1) {
      const url = this.urls[i]
      if (url) this.entries.delete(url)
    }
  }

  private pump(): void {
    if (this.stopped) return
    const limit = Math.min(this.urls.length, this.cursor + this.ahead)
    for (let i = this.cursor; i < limit; i += 1) {
      if (this.inflight >= this.concurrency) break
      const url = this.urls[i]
      if (!url || this.entries.has(url)) continue
      this.start(url)
    }
  }

  private start(url: string): void {
    this.inflight += 1
    const entry: Entry = {
      promise: this.download(url)
        .then((data) => {
          entry.data = data
          this.fetched += 1
          return data
        })
        .catch((err: Error) => {
          // 失败了就把这条记录删掉，hls.js 之后还会自己再来要一次
          this.entries.delete(url)
          throw err
        })
        .finally(() => {
          this.inflight -= 1
          this.pump()
        })
    }
    // 预取失败不能变成未处理的 rejection
    entry.promise.catch(() => undefined)
    this.entries.set(url, entry)
  }

  private download(url: string): Promise<ArrayBuffer> {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', url, true)
      xhr.responseType = 'arraybuffer'
      xhr.timeout = 30_000
      if (this.referer) {
        try {
          xhr.setRequestHeader('Referer', this.referer)
        } catch {
          /* 部分环境禁止改 Referer，忽略 */
        }
      }
      xhr.onload = (): void => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response) resolve(xhr.response)
        else reject(new Error(`HTTP ${xhr.status}`))
      }
      xhr.onerror = (): void => reject(new Error('network error'))
      xhr.ontimeout = (): void => reject(new Error('timeout'))
      xhr.onabort = (): void => reject(new Error('aborted'))
      xhr.send()
    })
  }

  private normalize(url: string): string {
    // 清单里可能是相对地址，hls.js 拼成绝对地址后才会来要，这里统一按绝对地址索引
    if (/^https?:\/\//i.test(url)) return url
    try {
      return new URL(url, this.urls[0] ?? location.href).href
    } catch {
      return url
    }
  }
}

/** 给 hls.js 用的伪 stats：它拿这些算带宽估计，给个乐观值即可 */
export function makeHitStats(bytes: number): Record<string, unknown> {
  const now = performance.now()
  return {
    aborted: false,
    loaded: bytes,
    retry: 0,
    total: bytes,
    chunkCount: 0,
    bwEstimate: bytes * 8,
    loading: { start: now, first: now, end: now },
    parsing: { start: now, end: now },
    buffering: { start: now, first: now, end: now },
    trequest: now,
    tfirst: now,
    tload: now
  }
}