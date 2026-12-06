/** IPC 通道名常量，主进程与渲染进程共用，避免字符串写错 */
export const IPC = {
  appInfo: 'app:info',
  openExternal: 'app:open-external',

  settingsGet: 'settings:get',
  settingsSet: 'settings:set',

  sourcesList: 'sources:list',
  sourcesAdd: 'sources:add',
  sourcesUpdate: 'sources:update',
  sourcesRemove: 'sources:remove',
  sourcesSync: 'sources:sync',
  sourcesSyncAll: 'sources:sync-all',
  sourcesPickFile: 'sources:pick-file',
  sourcesPresets: 'sources:presets',
  sourcesAddPreset: 'sources:add-preset',

  sitesList: 'sites:list',
  sitesSetEnabled: 'sites:set-enabled',
  sitesSetAllEnabled: 'sites:set-all-enabled',
  sitesTest: 'sites:test',

  searchRun: 'search:run',
  searchCancel: 'search:cancel',
  /** 主进程 → 渲染进程：每完成一个站点推一次 */
  searchProgress: 'search:progress',

  detailGet: 'detail:get',
  /** 给详情页的多个片源测速，快的前面 */
  detailSpeeds: 'detail:speeds',

  categoryList: 'category:list',
  categoryBrowse: 'category:browse',
  /** 后台预热某个分类页（鼠标划过就先把结果抓进缓存） */
  categoryPrefetch: 'category:prefetch',
  /** 主进程 → 渲染进程：分类浏览中每完成一个站点推一次 */
  categoryProgress: 'category:progress',
  /** 主进程 → 渲染进程：先用旧缓存上屏后，后台刷新完成推新的一页 */
  categoryUpdated: 'category:updated',

  liveLoad: 'live:load',
  liveResolve: 'live:resolve',
  /** 读线路体检缓存 */
  liveHealth: 'live:health',
  /** 体检一批线路（点开频道时懒体检 / 切分组时预热） */
  liveProbe: 'live:probe',
  liveClearHealth: 'live:clear-health',

  libraryGet: 'library:get',
  libraryToggleFavorite: 'library:toggle-favorite',
  libraryRemoveFavorite: 'library:remove-favorite',
  libraryClearFavorites: 'library:clear-favorites',
  libraryRecord: 'library:record',
  libraryRemoveHistory: 'library:remove-history-group',
  libraryClearHistory: 'library:clear-history',

  nostalgiaPosters: 'nostalgia:posters',
  /** 成人空间扩展片单（豆瓣题材标签聚合） */
  matureAuto: 'mature:auto',

  biliVideoList: 'bili:video-list',
  biliVideoAdd: 'bili:video-add',
  biliVideoRemove: 'bili:video-remove',
  biliVideoPlay: 'bili:video-play',

  playerDetect: 'player:detect',
  playerOpen: 'player:open',
  playerProbe: 'player:probe',
  imageData: 'image:data',
  imageStats: 'image:stats',
  listCacheAll: 'list-cache:all',
  listCacheSet: 'list-cache:set',
  listCacheClear: 'list-cache:clear',
  listCacheStats: 'list-cache:stats',
  prefsAll: 'prefs:all',
  prefsSet: 'prefs:set',
  cacheOverview: 'cache:overview',
  cacheClear: 'cache:clear',
  cacheClearAll: 'cache:clear-all',
  cacheReveal: 'cache:reveal',
  cacheSetLimit: 'cache:set-limit',
  cacheEnforce: 'cache:enforce',
  statusGet: 'status:get',
  statusActivity: 'status:activity',

  parseList: 'parse:list',
  parseResolve: 'parse:resolve',
  parseTest: 'parse:test',
  parseAdd: 'parse:add',
  parseRemove: 'parse:remove',
  parseResetStats: 'parse:reset-stats',

  /** 首页内容位。force=true 时忽略缓存重新拉一遍 */
  homeSections: 'home:sections',
  /** 主进程 → 渲染进程：后台刷新完成后的新内容位 */
  homeUpdated: 'home:updated',

  /** 当前热播：各大正版视频网站的热播电影、剧集 */
  hotGet: 'hot:get',
  /** 电视直播：后台刷新完频道表后推送更新 */
  liveUpdated: 'live:updated',
  /** 当前热播：后台补齐封面后推送更新 */
  hotUpdated: 'hot:updated',
  /** 纪录片专题 */
  docGet: 'doc:get',
  docUpdated: 'doc:updated',
  /** 独播资源：后台刷新完推送更新 */
  exclusiveUpdated: 'exclusive:updated',
  /** 独播资源：各平台自己标了独播 / 出品的影视内容 */
  exclusiveGet: 'exclusive:get',

  /** 豆瓣电影：分类浏览豆瓣条目，点一张卡去找播放源 */
  doubanGet: 'douban:get',
  doubanUpdated: 'douban:updated',
  /** VeryCD 资源频道 */
  verycdGet: 'verycd:get',
  /** 整个频道一次抓完（合并所有页） */
  verycdAll: 'verycd:all',
  biliGet: 'bili:get',
  catalogGet: 'catalog:get',
  aiFind: 'ai:find',
  /** AI 找片的实时进度（主进程 → 渲染进程，显示在底部状态栏） */
  aiStep: 'ai:step',
  /** AI 找片：某一部片已经搜完，先推给界面显示（不等全部跑完） */
  aiPartial: 'ai:partial',
  /** AI 找片：猜出候选片单后先推一份骨架，界面立刻能显示片名和理由 */
  aiPlan: 'ai:plan',
  catalogClasses: 'catalog:classes',
  verycdUpdated: 'verycd:updated',

  aiSummary: 'ai:summary',
  /** 带上从播放器里抽出来的画面，让模型真的看一遍 */
  aiSummaryVisual: 'ai:summary-visual',
  /** 详情页的整部剧情分析 */
  aiStory: 'ai:story',
  /** 演员专题 */
  blocklistList: 'blocklist:list',
  blocklistAdd: 'blocklist:add',
  blocklistRemove: 'blocklist:remove',
  blocklistClear: 'blocklist:clear',
  actorsGet: 'actors:get',
  actorsUpdated: 'actors:updated'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
