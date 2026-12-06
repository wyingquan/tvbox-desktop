import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  ActorTopic,
  AiStoryInput,
  AiFrame,
  AiSummaryInput,
  AiSummaryResult,
  AppInfo,
  AppSettings,
  CategoryBucket,
  CategoryPage,
  CategoryPageUpdate,
  BrowseProgress,
  MatureAutoResult,
  ConfigSource,
  BiliPage,
  BiliVideoItem,
  BiliVideoPlay,
  BlockItem,
  AiFindItem,
  AiFindPartial,
  AiFindResult,
  CatalogClass,
  CatalogPage,
  DoubanPage,
  SourcePresetInfo,
  FavoriteItem,
  HistoryItem,
  HomeSection,
  HotData,
  LibrarySnapshot,
  LiveResult,
  LiveResolved,
  LiveHealth,
  PlayerInfo,
  ProbeResult,
  ParseInfo,
  ParseResult,
  ParseTestResult,
  SearchOptions,
  SearchProgress,
  SearchResponse,
  Site,
  TestResult,
  VerycdPage,
  VodDetail
} from '@shared/types'

/** 豆瓣的查询条件（主进程按这套口径拼豆瓣的 tag） */
interface DoubanQuery {
  type: 'movie' | 'tv'
  tag: string
  genre: string
  year: string
  page: number
}

const api = {
  info: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.appInfo),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.openExternal, url),

  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.settingsGet),
    set: (patch: Partial<AppSettings>): Promise<AppSettings> =>
      ipcRenderer.invoke(IPC.settingsSet, patch)
  },

  sources: {
    list: (): Promise<ConfigSource[]> => ipcRenderer.invoke(IPC.sourcesList),
    add: (input: { name?: string; url: string; kind?: 'url' | 'file' }): Promise<ConfigSource> =>
      ipcRenderer.invoke(IPC.sourcesAdd, input),
    update: (
      id: string,
      patch: Partial<Pick<ConfigSource, 'name' | 'url' | 'enabled'>>
    ): Promise<ConfigSource> => ipcRenderer.invoke(IPC.sourcesUpdate, id, patch),
    remove: (id: string): Promise<void> => ipcRenderer.invoke(IPC.sourcesRemove, id),
    sync: (id: string): Promise<ConfigSource> => ipcRenderer.invoke(IPC.sourcesSync, id),
    syncAll: (): Promise<ConfigSource[]> => ipcRenderer.invoke(IPC.sourcesSyncAll),
    pickFile: (): Promise<string | null> => ipcRenderer.invoke(IPC.sourcesPickFile),
    presets: (): Promise<SourcePresetInfo[]> => ipcRenderer.invoke(IPC.sourcesPresets),
    addPreset: (id: string): Promise<ConfigSource> => ipcRenderer.invoke(IPC.sourcesAddPreset, id)
  },

  sites: {
    list: (): Promise<Site[]> => ipcRenderer.invoke(IPC.sitesList),
    setEnabled: (key: string, enabled: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.sitesSetEnabled, key, enabled),
    setAllEnabled: (keys: string[], enabled: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.sitesSetAllEnabled, keys, enabled),
    test: (key: string): Promise<TestResult> => ipcRenderer.invoke(IPC.sitesTest, key)
  },

  search: {
    run: (wd: string, options?: SearchOptions): Promise<SearchResponse> =>
      ipcRenderer.invoke(IPC.searchRun, wd, options),
    cancel: (): Promise<void> => ipcRenderer.invoke(IPC.searchCancel),
    /** 订阅进度事件，返回取消订阅的函数 */
    onProgress: (cb: (progress: SearchProgress) => void): (() => void) => {
      const listener = (_e: unknown, progress: SearchProgress): void => cb(progress)
      ipcRenderer.on(IPC.searchProgress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.searchProgress, listener)
      }
    }
  },

  detail: {
    get: (siteKey: string, vodId: string): Promise<VodDetail> =>
      ipcRenderer.invoke(IPC.detailGet, siteKey, vodId)
  },

  category: {
    list: (): Promise<CategoryBucket[]> => ipcRenderer.invoke(IPC.categoryList),
    browse: (bucket: string, sub = '', page = 1, year = ''): Promise<CategoryPage> =>
      ipcRenderer.invoke(IPC.categoryBrowse, bucket, sub, page, year),
    /** 预热：只抓不回传，命中缓存后点进去就是秒开 */
    prefetch: (bucket: string, sub = '', page = 1, year = ''): Promise<void> =>
      ipcRenderer.invoke(IPC.categoryPrefetch, bucket, sub, page, year),
    /** 订阅「缓存先用、后台刷新完成」的事件，返回取消订阅函数 */
    onUpdate: (cb: (update: CategoryPageUpdate) => void): (() => void) => {
      const listener = (_e: unknown, update: CategoryPageUpdate): void => cb(update)
      ipcRenderer.on(IPC.categoryUpdated, listener)
      return () => {
        ipcRenderer.removeListener(IPC.categoryUpdated, listener)
      }
    },
    /** 订阅「某个站点这一页已就绪」的进度事件，返回取消订阅函数 */
    onProgress: (cb: (progress: BrowseProgress) => void): (() => void) => {
      const listener = (_e: unknown, progress: BrowseProgress): void => cb(progress)
      ipcRenderer.on(IPC.categoryProgress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.categoryProgress, listener)
      }
    }
  },

  home: {
    /** 首页内容位。force=true 时忽略缓存重新拉 */
    sections: (force = false): Promise<HomeSection[]> =>
      ipcRenderer.invoke(IPC.homeSections, force),
    /** 订阅「后台刷新完成」的新内容位，返回取消订阅函数 */
    onUpdate: (cb: (sections: HomeSection[]) => void): (() => void) => {
      const listener = (_e: unknown, sections: HomeSection[]): void => cb(sections)
      ipcRenderer.on(IPC.homeUpdated, listener)
      return () => {
        ipcRenderer.removeListener(IPC.homeUpdated, listener)
      }
    }
  },

  hot: {
    /** 当前热播：各大正版平台的热播电影、剧集。force=true 时跳过缓存 */
    get: (force = false): Promise<HotData> => ipcRenderer.invoke(IPC.hotGet, force),
    /** 封面补齐后会推一版新数据，返回取消订阅函数 */
    onUpdated: (cb: (data: HotData) => void): (() => void) => {
      const handler = (_e: unknown, data: HotData): void => cb(data)
      ipcRenderer.on(IPC.hotUpdated, handler)
      return () => ipcRenderer.removeListener(IPC.hotUpdated, handler)
    }
  },

  doc: {
    /** 纪录片专题。force=true 时跳过缓存 */
    get: (force = false): Promise<HotData> => ipcRenderer.invoke(IPC.docGet, force),
    onUpdated: (cb: (data: HotData) => void): (() => void) => {
      const handler = (_e: unknown, data: HotData): void => cb(data)
      ipcRenderer.on(IPC.docUpdated, handler)
      return () => ipcRenderer.removeListener(IPC.docUpdated, handler)
    }
  },

  exclusive: {
    /** 独播资源：各平台自己标了独播 / 出品的内容。force=true 时跳过缓存 */
    get: (force = false): Promise<HotData> => ipcRenderer.invoke(IPC.exclusiveGet, force),
    onUpdated: (cb: (data: HotData) => void): (() => void) => {
      const handler = (_e: unknown, data: HotData): void => cb(data)
      ipcRenderer.on(IPC.exclusiveUpdated, handler)
      return () => ipcRenderer.removeListener(IPC.exclusiveUpdated, handler)
    }
  },

  douban: {
    /** 豆瓣电影：按豆瓣自己的类型/标签/题材/年代取一页。force=true 跳过缓存 */
    get: (query: DoubanQuery, force = false): Promise<DoubanPage> =>
      ipcRenderer.invoke(IPC.doubanGet, query, force),
    /** 封面补齐后会推一版新数据 */
    onUpdated: (cb: (page: DoubanPage) => void): (() => void) => {
      const handler = (_e: unknown, page: DoubanPage): void => cb(page)
      ipcRenderer.on(IPC.doubanUpdated, handler)
      return () => ipcRenderer.removeListener(IPC.doubanUpdated, handler)
    }
  },

  actors: {
    get: (force?: boolean): Promise<ActorTopic> => ipcRenderer.invoke(IPC.actorsGet, force),
    onUpdated: (cb: (topic: ActorTopic) => void): (() => void) => {
      const handler = (_e: unknown, topic: ActorTopic): void => cb(topic)
      ipcRenderer.on(IPC.actorsUpdated, handler)
      return () => ipcRenderer.removeListener(IPC.actorsUpdated, handler)
    }
  },

  blocklist: {
    list: (): Promise<BlockItem[]> => ipcRenderer.invoke(IPC.blocklistList),
    add: (input: { name?: string; pic?: string }): Promise<BlockItem[]> =>
      ipcRenderer.invoke(IPC.blocklistAdd, input),
    remove: (key: string): Promise<BlockItem[]> => ipcRenderer.invoke(IPC.blocklistRemove, key),
    clear: (): Promise<void> => ipcRenderer.invoke(IPC.blocklistClear)
  },

  nostalgia: {
    /** 80 后专题的海报，按片名批量去豆瓣取封面（主进程有 30 天缓存） */
    posters: (
      names: Array<string | { name: string; year?: number; kind?: 'anime' | 'film'; query?: string }>,
      force = false
    ): Promise<Record<string, string>> =>
      ipcRenderer.invoke(IPC.nostalgiaPosters, names, force)
  },

  listCache: {
    /** 列表页缓存：一次全量取回（启动时铺一次） */
    all: (): Promise<Record<string, { at: number; data: unknown }>> =>
      ipcRenderer.invoke(IPC.listCacheAll),
    set: (key: string, data: unknown, at?: number): Promise<void> =>
      ipcRenderer.invoke(IPC.listCacheSet, key, data, at),
    clear: (): Promise<void> => ipcRenderer.invoke(IPC.listCacheClear),
    stats: (): Promise<{ rows: number; bytes: number }> => ipcRenderer.invoke(IPC.listCacheStats)
  },

  cache: {
    /** 缓存面板：kv / img / list_cache 三块的占用明细 */
    overview: (): Promise<{
      dbPath: string
      dbBytes: number
      rows: Array<{ scope: 'kv' | 'img' | 'list_cache'; key: string; bytes: number; at: number }>
      total: { rows: number; bytes: number }
      limit: number
      usage: { kv: number; img: number; list: number; total: number }
    }> => ipcRenderer.invoke(IPC.cacheOverview),
    clear: (scope: 'kv' | 'img' | 'list_cache', key: string): Promise<unknown> =>
      ipcRenderer.invoke(IPC.cacheClear, scope, key),
    clearAll: (): Promise<unknown> => ipcRenderer.invoke(IPC.cacheClearAll),
    reveal: (): Promise<void> => ipcRenderer.invoke(IPC.cacheReveal),
    /** 设置缓存体积上限（字节，0 = 不限），会立刻裁一次 */
    setLimit: (bytes: number): Promise<unknown> => ipcRenderer.invoke(IPC.cacheSetLimit, bytes),
    /** 立即按上限整理：只清最旧的图片与列表快照 */
    enforce: (): Promise<unknown> => ipcRenderer.invoke(IPC.cacheEnforce)
  },

  status: {
    /** 底部状态栏：看过 / 加黑 / 缓存占用 / 今日时长 / 当前在干什么 */
    get: (): Promise<{
      watched: number
      blocked: number
      cacheBytes: number
      todaySeconds: number
      activity: string
    }> => ipcRenderer.invoke(IPC.statusGet),
    /** 上报当前界面在干什么 */
    activity: (text: string): Promise<void> => ipcRenderer.invoke(IPC.statusActivity, text)
  },

  prefs: {
    all: (): Promise<Record<string, unknown>> => ipcRenderer.invoke(IPC.prefsAll),
    set: (patch: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke(IPC.prefsSet, patch)
  },

  image: {
    /** 海报 / 封面：主进程拉取并缓存进 SQLite，返回 data URL（失败给空串） */
    data: (url: string): Promise<string> => ipcRenderer.invoke(IPC.imageData, url),
    stats: (): Promise<{ rows: number; bytes: number }> => ipcRenderer.invoke(IPC.imageStats)
  },

  mature: {
    /** 成人空间扩展片单：按题材标签从豆瓣聚合，force=true 跳过缓存 */
    auto: (force = false): Promise<MatureAutoResult> => ipcRenderer.invoke(IPC.matureAuto, force)
  },

  bili: {
    /** B站导航：zone 见主进程 BILI_ZONES；pgcIndex 分区支持 page / order 翻页与排序 */
    get: (zone: string, page = 1, order = 3, force = false): Promise<BiliPage> =>
      ipcRenderer.invoke(IPC.biliGet, zone, page, order, force),
    /** 自己粘 BV 号收进来的单个视频 */
    videos: (): Promise<BiliVideoItem[]> => ipcRenderer.invoke(IPC.biliVideoList),
    addVideo: (input: string): Promise<BiliVideoItem> => ipcRenderer.invoke(IPC.biliVideoAdd, input),
    removeVideo: (bvid: string): Promise<void> => ipcRenderer.invoke(IPC.biliVideoRemove, bvid),
    videoUrl: (bvid: string): Promise<BiliVideoPlay> => ipcRenderer.invoke(IPC.biliVideoPlay, bvid)
  },

  catalog: {
    /** 采集站整库的分类列表 */
    classes: (force = false): Promise<CatalogClass[]> =>
      ipcRenderer.invoke(IPC.catalogClasses, force),
    /** 整库列表：分类 / 年份 / 页码 */
    get: (opts?: { typeId?: number; year?: string; page?: number; force?: boolean }): Promise<CatalogPage> =>
      ipcRenderer.invoke(IPC.catalogGet, opts ?? {})
  },

  verycd: {
    /** 整个频道一次抓完，返回合并后的列表 */
    all: (channel: string, force?: boolean): Promise<VerycdPage> =>
      ipcRenderer.invoke(IPC.verycdAll, channel, force),
    /** VeryCD 频道页。force=true 跳过缓存 */
    get: (channel: string, page = 1, force = false): Promise<VerycdPage> =>
      ipcRenderer.invoke(IPC.verycdGet, channel, page, force),
    onUpdated: (cb: (page: VerycdPage) => void): (() => void) => {
      const handler = (_e: unknown, page: VerycdPage): void => cb(page)
      ipcRenderer.on(IPC.verycdUpdated, handler)
      return () => ipcRenderer.removeListener(IPC.verycdUpdated, handler)
    }
  },

  live: {
    load: (force = false): Promise<LiveResult> => ipcRenderer.invoke(IPC.liveLoad, force),
    resolve: (url: string): Promise<LiveResolved> => ipcRenderer.invoke(IPC.liveResolve, url),
    health: (): Promise<Record<string, LiveHealth>> => ipcRenderer.invoke(IPC.liveHealth),
    probe: (
      urls: string[],
      options?: { timeout?: number; force?: boolean }
    ): Promise<Record<string, LiveHealth>> => ipcRenderer.invoke(IPC.liveProbe, urls, options),
    clearHealth: (): Promise<Record<string, LiveHealth>> => ipcRenderer.invoke(IPC.liveClearHealth),
    /** 后台刷完频道表会推一版，返回取消订阅函数 */
    onUpdate: (cb: (result: LiveResult) => void): (() => void) => {
      const listener = (_e: unknown, result: LiveResult): void => cb(result)
      ipcRenderer.on(IPC.liveUpdated, listener)
      return () => {
        ipcRenderer.removeListener(IPC.liveUpdated, listener)
      }
    }
  },

  library: {
    get: (): Promise<LibrarySnapshot> => ipcRenderer.invoke(IPC.libraryGet),
    toggleFavorite: (input: Omit<FavoriteItem, 'addedAt'>): Promise<{ favorited: boolean }> =>
      ipcRenderer.invoke(IPC.libraryToggleFavorite, input),
    removeFavorite: (key: string): Promise<void> =>
      ipcRenderer.invoke(IPC.libraryRemoveFavorite, key),
    clearFavorites: (): Promise<void> => ipcRenderer.invoke(IPC.libraryClearFavorites),
    record: (input: Omit<HistoryItem, 'updatedAt'>): Promise<void> =>
      ipcRenderer.invoke(IPC.libraryRecord, input),
    /** key 是归一化片名（HistoryGroup.key），会删掉这部片在所有源上的记录 */
    removeHistory: (key: string): Promise<void> => ipcRenderer.invoke(IPC.libraryRemoveHistory, key),
    clearHistory: (): Promise<void> => ipcRenderer.invoke(IPC.libraryClearHistory)
  },

  detailSpeeds: (items: Array<{ siteKey: string; vodId: string }>): Promise<Record<string, number>> =>
    ipcRenderer.invoke(IPC.detailSpeeds, items),

  player: {
    detect: (): Promise<PlayerInfo[]> => ipcRenderer.invoke(IPC.playerDetect),
    open: (url: string, title: string, playerPath?: string): Promise<{ player: string; args: string[] }> =>
      ipcRenderer.invoke(IPC.playerOpen, url, title, playerPath),
    probe: (url: string): Promise<ProbeResult> => ipcRenderer.invoke(IPC.playerProbe, url)
  },

  parse: {
    list: (): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseList),
    /** 网页型地址走解析换直链；直链会原样返回（direct=true） */
    resolve: (url: string, options?: { flag?: string; prefer?: string }): Promise<ParseResult> =>
      ipcRenderer.invoke(IPC.parseResolve, url, options ?? {}),
    test: (url: string, target?: string): Promise<ParseTestResult> =>
      ipcRenderer.invoke(IPC.parseTest, url, target),
    add: (input: {
      name?: string
      type?: number
      url: string
      flags?: string[]
    }): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseAdd, input),
    remove: (url: string): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseRemove, url),
    resetStats: (): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseResetStats)
  },

  ai: {
    summarize: (input: AiSummaryInput): Promise<AiSummaryResult> =>
      ipcRenderer.invoke(IPC.aiSummary, input),
    /** frames 是渲染进程从 <video> 抽的帧，走 IPC 传给主进程拼成多模态请求 */
    summarizeVisual: (input: AiSummaryInput, frames: AiFrame[]): Promise<AiSummaryResult> =>
      ipcRenderer.invoke(IPC.aiSummaryVisual, input, frames),
    /** 详情页：整部片子的剧情分析 */
    story: (input: AiStoryInput): Promise<AiSummaryResult> =>
      ipcRenderer.invoke(IPC.aiStory, input),
    /** AI 找片：一句描述 → 可能的片子 + 本站能搜到的播放源 */
    find: (query: string): Promise<AiFindResult> => ipcRenderer.invoke(IPC.aiFind, query),
    /** 订阅候选片单骨架：AI 一猜出来就推，界面立刻显示片名与理由 */
    onPlan: (cb: (items: AiFindItem[]) => void): (() => void) => {
      const handler = (_e: unknown, items: AiFindItem[]): void => cb(items)
      ipcRenderer.on(IPC.aiPlan, handler)
      return () => {
        ipcRenderer.removeListener(IPC.aiPlan, handler)
      }
    },
    /** 订阅逐条产出：某部片搜完立刻推过来，界面可以边搜边显示 */
    onPartial: (cb: (p: AiFindPartial) => void): (() => void) => {
      const handler = (_e: unknown, p: AiFindPartial): void => cb(p)
      ipcRenderer.on(IPC.aiPartial, handler)
      return () => {
        ipcRenderer.removeListener(IPC.aiPartial, handler)
      }
    },
    /** 订阅 AI 找片的实时步骤（「正在让 AI 猜片名…」「找源 3/6…」），返回取消订阅函数 */
    onStep: (cb: (text: string) => void): (() => void) => {
      const handler = (_e: unknown, text: string): void => cb(text)
      ipcRenderer.on(IPC.aiStep, handler)
      return () => {
        ipcRenderer.removeListener(IPC.aiStep, handler)
      }
    }
  }
}

export type DesktopApi = typeof api

contextBridge.exposeInMainWorld('api', api)
