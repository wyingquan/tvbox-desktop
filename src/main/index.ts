import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron'
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { AiFrame, AiStoryInput, AiSummaryInput, AppInfo, FavoriteItem, HistoryItem, SearchOptions, SearchResponse } from '@shared/types'
import { getVodDetail, measureSourceSpeeds } from './services/detail'
import { summarizeEpisode, summarizeEpisodeVisual, summarizeStory } from './services/ai'
import {
  browseCategory,
  clearCategoryCache,
  listCategories,
  prefetchCategory,
  setCategoryUpdateListener
} from './services/category'
import { clearHomeCache, listHomeSections, setHomeUpdateListener } from './services/home'
import { getHotData, onHotDataUpdate } from './services/hot'
import { getExclusiveData, onExclusiveDataUpdate } from './services/exclusive'
import { getDocData, onDocDataUpdate } from './services/doc'
import { getDoubanPage, onDoubanDataUpdate } from './services/douban'
import { getVerycdAll, getVerycdPage, onVerycdDataUpdate } from './services/verycd'
import { getActorTopic, onActorDataUpdate } from './services/actors'
import { getBiliPage } from './services/bili'
import { getMatureAuto } from './services/matureAuto'
import { addBiliVideo, getBiliVideoPlay, listBiliVideos, removeBiliVideo } from './services/biliVideo'
import { getNostalgiaPosters } from './services/nostalgiaPoster'
import { imageCacheStats, imageDataUrl } from './services/imageStore'
import {
  cacheClear,
  cacheClearAll,
  cacheEnforce,
  cacheOverview,
  cacheSetLimit,
  cacheReveal
} from './services/cacheAdmin'
import {
  listCacheAll,
  listCacheClear,
  listCacheSet,
  listCacheStats,
  prefsAll,
  prefsSet
} from './services/listCache'
import { aiFind } from './services/aiFind'
import { getCatalogClasses, getCatalogPage } from './services/catalog'
import { addBlocked, clearBlocked, listBlocked, removeBlocked } from './services/blocklist'
import { clearLiveCache, loadLive, setLiveUpdateListener } from './services/live'
import { clearHealth, getHealth, probeLines } from './services/liveHealth'
import { headersFor, resolveRoomUrl } from './services/streamResolve'
import {
  clearFavorites,
  clearHistory,
  getLibrary,
  recordHistory,
  removeFavorite,
  removeHistoryGroup,
  toggleFavorite
} from './services/library'
import { ensureReachableProxy } from './services/proxy'
import { detectPlayers, openInPlayer, probePlayable } from './services/player'
import {
  addParse,
  listParses,
  removeParse,
  resetParseStats,
  resolvePlayUrl,
  testParse
} from './services/parse'
import type { ResolveOptions } from './services/parse'
import { cancelSearch, searchAll } from './services/search'
import { DEFAULT_SETTINGS, getSettings, saveSettings } from './services/settings'
import { getSites, setSiteEnabled, setSitesEnabled, testSite } from './services/sites'
import { addPreset, ensureBundledSources, listPresets } from './services/presets'
import {
  addSource,
  hydrate,
  listSources,
  removeSource,
  syncAll,
  syncSource,
  updateSource
} from './services/sources'
import { flushActivityClock, setActivity, startActivityClock, statusSnapshot } from './services/activity'
import { enforceCacheLimit } from './services/cacheQuota'
import { flushStore, hydrateLegacy } from './services/store'

// ── 数据目录 ─────────────────────────────────────────────────────────────
// Windows：跟着程序走（便携形态），开发时是项目根下的 data/，打包后是 exe 同级的 data/。
// macOS：放到 ~/Library/Application Support/TVBox Desktop。
//        不能放在 .app 里面——应用拖到 /Applications、改名或覆盖升级，配置就跟着没了。
// 必须在 app ready 之前调用，否则 Chromium 已经把缓存写进默认的 userData 了。
const DATA_DIR =
  process.platform === 'darwin'
    ? join(app.getPath('appData'), 'TVBox Desktop')
    : join(app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath(), 'data')

const STORE_FILES = [
  'settings',
  'sources',
  'sites',
  'history',
  'favorites',
  'bundled-sources'
]

/** 把旧位置的数据搬过来，避免换版本 / 换机器后配置丢失 */
function migrateLegacyData(legacy: string): void {
  if (legacy === DATA_DIR) return
  for (const name of STORE_FILES) {
    const from = join(legacy, `${name}.json`)
    const to = join(DATA_DIR, `${name}.json`)
    if (existsSync(to) || !existsSync(from)) continue
    try {
      copyFileSync(from, to)
    } catch {
      // 搬不动就算了，用默认值重建
    }
  }
  // 内置订阅的配置副本也一起搬，否则「配置源」里的条目会指向不存在的文件
  const presetsFrom = join(legacy, 'presets')
  const presetsTo = join(DATA_DIR, 'presets')
  if (existsSync(presetsFrom) && !existsSync(presetsTo)) {
    try {
      cpSync(presetsFrom, presetsTo, { recursive: true })
    } catch {
      /* 订阅可以重新点「添加」再生成，失败不致命 */
    }
  }
}

function redirectUserData(): void {
  const defaultUserData = app.getPath('userData')
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    app.setPath('userData', DATA_DIR)
    // 缓存单独放一层，让数据目录根下只剩我们自己的几个 json
    app.setPath('sessionData', join(DATA_DIR, 'session'))
  } catch (err) {
    // 建不出来（比如装到了只读位置）就退回默认目录，至少保证程序能启动
    console.error('[data] 无法切到数据目录，继续用默认目录：', err)
    return
  }
  migrateLegacyData(defaultUserData)
  // macOS 上旧版本把 data/ 写在了 .app 里面（Resources/app/data、MacOS/data），
  // 这两种位置也顺手迁一次，省得用户升级后看到空列表。
  if (process.platform === 'darwin') {
    migrateLegacyData(join(app.getAppPath(), 'data'))
    migrateLegacyData(join(dirname(app.getPath('exe')), 'data'))
  }
}

redirectUserData()

let mainWindow: BrowserWindow | null = null

async function createWindow(): Promise<void> {
  const saved = (await getSettings()).window
  mainWindow = new BrowserWindow({
    width: saved.width || DEFAULT_SETTINGS.window.width,
    height: saved.height || DEFAULT_SETTINGS.window.height,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    // 纯白风格：先把底色刷白，避免启动瞬间的黑屏闪烁
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // 必须关掉：渲染进程的页面源是 file://，而海报图与 m3u8 分片大多来自
      // 第三方 http(s) 站点，hls.js 用 XHR 拉分片时会被同源策略拦下。
      webSecurity: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())

  // 窗口尺寸记忆：拖动时防抖 400ms 再落盘，避免频繁写文件
  let resizeTimer: NodeJS.Timeout | null = null
  mainWindow.on('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isMaximized() || mainWindow.isMinimized()) return
      const [width, height] = mainWindow.getSize()
      void saveSettings({ window: { width, height } })
    }, 400)
  })

  // 外部链接一律交给系统浏览器，不在应用内开新窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.appInfo, (): AppInfo => {
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform} ${process.arch}`,
      userData: app.getPath('userData')
    }
  })

  ipcMain.handle(IPC.openExternal, async (_e, url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('仅支持打开 http/https 链接')
    await shell.openExternal(url)
  })

  ipcMain.handle(IPC.settingsGet, () => getSettings())
  ipcMain.handle(IPC.settingsSet, (_e, patch) => saveSettings(patch))

  // 配置源一变，直播频道缓存和分类树缓存就作废：否则换完订阅再进「电视直播」
  // 或「分类浏览」还会看到上一个源的分组 / 分类。
  // 放在这里而不是 sources.ts 里，是因为 live.ts / category.ts 都依赖 sources.ts，反向 import 会成环。
  ipcMain.handle(IPC.sourcesList, () => listSources())
  ipcMain.handle(IPC.sourcesAdd, async (_e, input) => {
    const result = await addSource(input)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesUpdate, async (_e, id: string, patch) => {
    const result = await updateSource(id, patch)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesRemove, async (_e, id: string) => {
    await removeSource(id)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
  })
  ipcMain.handle(IPC.sourcesSync, async (_e, id: string) => {
    const result = await syncSource(id)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesSyncAll, async () => {
    const result = await syncAll()
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesPickFile, async (): Promise<string | null> => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择配置文件',
      filters: [{ name: 'JSON 配置', extensions: ['json'] }],
      properties: ['openFile']
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.sourcesPresets, () => listPresets())
  ipcMain.handle(IPC.sourcesAddPreset, (_e, id: string) => addPreset(id))

  ipcMain.handle(IPC.sitesList, () => getSites())
  ipcMain.handle(IPC.sitesSetEnabled, (_e, key: string, enabled: boolean) =>
    setSiteEnabled(key, enabled)
  )
  ipcMain.handle(IPC.sitesSetAllEnabled, (_e, keys: string[], enabled: boolean) =>
    setSitesEnabled(keys, enabled)
  )
  ipcMain.handle(IPC.sitesTest, (_e, key: string) => testSite(key))

  ipcMain.handle(
    IPC.searchRun,
    async (_e, wd: string, options?: SearchOptions): Promise<SearchResponse> => {
      return searchAll(wd, options ?? {}, (result, done, total) => {
        // 边搜边推：界面可以先把已完成的站点铺出来，不必等最慢的那个
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.searchProgress, { wd, done, total, result })
        }
      })
    }
  )
  ipcMain.handle(IPC.searchCancel, () => {
    cancelSearch()
  })

  ipcMain.handle(IPC.detailGet, (_e, siteKey: string, vodId: string) =>
    getVodDetail(siteKey, vodId)
  )

  ipcMain.handle(
    IPC.categoryPrefetch,
    (_e, bucket: string, sub: string, page: number, year: string) => {
      prefetchCategory(bucket, sub, page, year)
    }
  )
  setCategoryUpdateListener((update) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.categoryUpdated, update)
    }
  })
  ipcMain.handle(IPC.categoryList, () => listCategories())
  ipcMain.handle(IPC.categoryBrowse, (_e, bucket: string, sub: string, page: number, year: string) =>
    browseCategory(bucket, sub, page, year, (result, done, total) => {
      // 边取边推：界面先把已经回来的站点铺出来，不必等最慢的那个
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.categoryProgress, {
          bucket,
          sub,
          year,
          page,
          done,
          total,
          result
        })
      }
    })
  )

  ipcMain.handle(IPC.liveLoad, (_e, force?: boolean) => loadLive(Boolean(force)))
  setLiveUpdateListener((result) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.liveUpdated, result)
  })
  ipcMain.handle(IPC.liveResolve, (_e, url: string) => resolveRoomUrl(url))
  ipcMain.handle(IPC.liveHealth, () => getHealth())
  ipcMain.handle(IPC.liveProbe, (_e, urls: string[], options?: { timeout?: number; force?: boolean }) =>
    probeLines(Array.isArray(urls) ? urls : [], options ?? {})
  )
  ipcMain.handle(IPC.liveClearHealth, () => clearHealth())

  ipcMain.handle(IPC.libraryGet, () => getLibrary())
  ipcMain.handle(IPC.libraryToggleFavorite, (_e, input: Omit<FavoriteItem, 'addedAt'>) =>
    toggleFavorite(input)
  )
  ipcMain.handle(IPC.libraryRemoveFavorite, (_e, key: string) => removeFavorite(key))
  ipcMain.handle(IPC.libraryClearFavorites, () => clearFavorites())
  ipcMain.handle(IPC.libraryRecord, (_e, input: Omit<HistoryItem, 'updatedAt'>) =>
    recordHistory(input)
  )
  ipcMain.handle(IPC.libraryRemoveHistory, (_e, key: string) => removeHistoryGroup(key))
  ipcMain.handle(IPC.libraryClearHistory, () => clearHistory())

  ipcMain.handle(IPC.cacheOverview, () => cacheOverview())
  ipcMain.handle(IPC.cacheClear, (_e, scope: 'kv' | 'img' | 'list_cache', key: string) =>
    cacheClear(scope, key)
  )
  ipcMain.handle(IPC.cacheClearAll, () => cacheClearAll())
  ipcMain.handle(IPC.cacheReveal, () => cacheReveal())
  ipcMain.handle(IPC.cacheSetLimit, (_e, bytes: number) => cacheSetLimit(bytes))
  ipcMain.handle(IPC.cacheEnforce, () => cacheEnforce())
  ipcMain.handle(IPC.statusGet, () => statusSnapshot())
  ipcMain.handle(IPC.statusActivity, (_e, text: string) => setActivity(text))

  ipcMain.handle(IPC.listCacheAll, () => listCacheAll())
  ipcMain.handle(IPC.listCacheSet, (_e, key: string, data: unknown, at?: number) =>
    listCacheSet(key, data, at)
  )
  ipcMain.handle(IPC.listCacheClear, () => listCacheClear())
  ipcMain.handle(IPC.listCacheStats, () => listCacheStats())
  ipcMain.handle(IPC.prefsAll, () => prefsAll())
  ipcMain.handle(IPC.prefsSet, (_e, patch: Record<string, unknown>) => prefsSet(patch))

  ipcMain.handle(IPC.imageData, (_e, url: string) => imageDataUrl(url))
  ipcMain.handle(IPC.imageStats, () => imageCacheStats())

  ipcMain.handle(IPC.nostalgiaPosters, (_e, names: never[], force?: boolean) =>
    getNostalgiaPosters(names, Boolean(force))
  )

  ipcMain.handle(IPC.biliVideoList, () => listBiliVideos())
  ipcMain.handle(IPC.biliVideoAdd, (_e, input: string) => addBiliVideo(input))
  ipcMain.handle(IPC.biliVideoRemove, (_e, bvid: string) => removeBiliVideo(bvid))
  ipcMain.handle(IPC.biliVideoPlay, (_e, bvid: string) => getBiliVideoPlay(bvid))

  ipcMain.handle(IPC.playerDetect, () => detectPlayers())
  ipcMain.handle(
    IPC.detailSpeeds,
    (_e, items: Array<{ siteKey: string; vodId: string }>) => measureSourceSpeeds(items)
  )
  ipcMain.handle(IPC.playerOpen, (_e, url: string, title: string, playerPath?: string) =>
    openInPlayer(url, title, playerPath)
  )
  ipcMain.handle(IPC.playerProbe, (_e, url: string) => probePlayable(url))

  ipcMain.handle(IPC.parseList, () => listParses())
  ipcMain.handle(
    IPC.parseResolve,
    (_e, url: string, options: ResolveOptions) => resolvePlayUrl(url, options)
  )
  ipcMain.handle(IPC.parseTest, (_e, url: string, target?: string) => testParse(url, target))
  ipcMain.handle(
    IPC.parseAdd,
    (_e, input: { name?: string; type?: number; url: string; flags?: string[] }) => addParse(input)
  )
  ipcMain.handle(IPC.parseRemove, (_e, url: string) => removeParse(url))
  ipcMain.handle(IPC.parseResetStats, () => resetParseStats())

  setHomeUpdateListener((sections) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.homeUpdated, sections)
    }
  })
  ipcMain.handle(IPC.homeSections, (_e, force?: boolean) => listHomeSections(force === true))
  ipcMain.handle(IPC.hotGet, (_e, force?: boolean) => getHotData(force === true))
  onHotDataUpdate((data) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.hotUpdated, data)
  })
  ipcMain.handle(IPC.exclusiveGet, (_e, force?: boolean) => getExclusiveData(force === true))
  ipcMain.handle(IPC.docGet, (_e, force?: boolean) => getDocData(force === true))
  onDocDataUpdate((data) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.docUpdated, data)
  })
  onExclusiveDataUpdate((data) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.exclusiveUpdated, data)
  })

  ipcMain.handle(IPC.doubanGet, (_e, query, force?: boolean) =>
    getDoubanPage(query, force === true)
  )
  onDoubanDataUpdate((page) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.doubanUpdated, page)
  })
  ipcMain.handle(IPC.blocklistList, () => listBlocked())
  ipcMain.handle(IPC.blocklistAdd, (_e, input: { name?: string; pic?: string }) => addBlocked(input))
  ipcMain.handle(IPC.blocklistRemove, (_e, key: string) => removeBlocked(key))
  ipcMain.handle(IPC.blocklistClear, () => clearBlocked())
  ipcMain.handle(IPC.matureAuto, (_e, force?: boolean) => getMatureAuto(force === true))
  ipcMain.handle(IPC.actorsGet, (_e, force?: boolean) => getActorTopic(force))
  onActorDataUpdate((topic) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.actorsUpdated, topic)
  })
  ipcMain.handle(
    IPC.biliGet,
    (_e, zone: string, page?: number, order?: number, force?: boolean) =>
      getBiliPage(zone, { page, order, force: force === true })
  )
  ipcMain.handle(IPC.aiFind, (e, query: string) =>
    aiFind(
      query,
      (text) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.aiStep, text)
      },
      (item, done, total) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.aiPartial, { item, done, total })
      },
      (items) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.aiPlan, items)
      }
    )
  )
  ipcMain.handle(IPC.catalogClasses, (_e, force?: boolean) => getCatalogClasses(force === true))
  ipcMain.handle(IPC.catalogGet, (_e, opts?: { typeId?: number; year?: string; page?: number; force?: boolean }) =>
    getCatalogPage(opts ?? {})
  )
  ipcMain.handle(IPC.verycdAll, (_e, channel: string, force?: boolean) =>
    getVerycdAll(channel, force)
  )
  ipcMain.handle(IPC.verycdGet, (_e, channel: string, page?: number, force?: boolean) =>
    getVerycdPage(channel, page ?? 1, force === true)
  )
  onVerycdDataUpdate((data) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.verycdUpdated, data)
  })

  ipcMain.handle(IPC.aiSummary, (_e, input: AiSummaryInput) => summarizeEpisode(input))
  ipcMain.handle(IPC.aiStory, (_e, input: AiStoryInput) => summarizeStory(input))
  ipcMain.handle(IPC.aiSummaryVisual, (_e, input: AiSummaryInput, frames: AiFrame[]) =>
    summarizeEpisodeVisual(input, frames)
  )
}

void app.whenReady().then(async () => {
  app.setAppUserModelId('com.tvbox.desktop')

  // 必须在建窗口之前跑完：系统代理指向一个没在监听的端口时（代理软件退出了、
  // Windows 的代理开关还留着），Chromium 的每个请求都会 ERR_PROXY_CONNECTION_FAILED，
  // 海报和视频全黑，而主进程的 Node fetch 不读系统代理所以看起来一切正常。
  await ensureReachableProxy()

  // 老版本的 xxx.json 缓存一次性搬进 cache.db（SQLite），之后只认数据库
  await hydrateLegacy()

  // 启动时按用户设的上限整理一次（上次退出前可能已经超了）
  startActivityClock()

  try {
    enforceCacheLimit()
  } catch (err) {
    console.error('[main] 启动缓存整理失败', err)
  }

  // 房间号频道（huya:// / douyin://）换出来的 m3u8 带防盗链，
  // 而 hls.js 没法自己设 Referer（forbidden header，会被静默忽略），只能在会话层补。
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*/*'] },
    (details, callback) => {
      const extra = headersFor(details.url)
      if (extra) Object.assign(details.requestHeaders, extra)
      callback({ requestHeaders: details.requestHeaders })
    }
  )

  registerIpc()
  await hydrate()
  // 装完即用：一个配置源都没有时（全新安装）自动装好内置订阅并同步一次，
  // 用户打开就能搜、能看直播，不必先自己去找订阅地址。
  await ensureBundledSources()
  await createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  flushActivityClock()
  void flushStore()
})
