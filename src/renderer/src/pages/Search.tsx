import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { EmptyState } from '@/components/EmptyState'
import { VodCard } from '@/components/VodCard'
import { useNavigate } from 'react-router-dom'
import { hydratePrefs, readPref, writePref } from '@/hooks/usePrefs'
import { Icon } from '@/components/icons'
import { endTask, updateTask } from '@/store/activity'
import { mergeResults, useApp } from '@/store/useApp'
import { normalizeName } from '@/utils/normalize'
import type { CategoryBucket } from '@shared/types'

/** 已经预热过的分类页，避免同一个 chip 反复触发 */
const warmed = new Set<string>()

/** 鼠标划过就先在后台把这页抓下来：真点进去时通常已经命中缓存，秒出 */
function warm(bucket: string, sub = '', year = ''): void {
  const key = `${bucket}::${sub}::${year}`
  if (warmed.has(key) || !bucket) return
  warmed.add(key)
  void window.api.category.prefetch(bucket, sub, 1, year)
}

export function Search(): JSX.Element {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const sites = useApp((s) => s.sites)
  const search = useApp((s) => s.search)
  const runSearch = useApp((s) => s.runSearch)
  const clearSearch = useApp((s) => s.clearSearch)
  const categories = useApp((s) => s.categories)
  const categoriesLoading = useApp((s) => s.categoriesLoading)
  const loadCategories = useApp((s) => s.loadCategories)
  const browse = useApp((s) => s.browse)
  const browseCategory = useApp((s) => s.browseCategory)
  const goToPage = useApp((s) => s.goToPage)
  const setPerScreen = useApp((s) => s.setPerScreen)
  const prefetchPage = useApp((s) => s.prefetchPage)
  const clearBrowse = useApp((s) => s.clearBrowse)
  const filterCommentary = useApp((s) => s.settings?.filterCommentary ?? true)
  const updateSettings = useApp((s) => s.updateSettings)

  const wdParam = params.get('wd') ?? ''
  const [siteFilter, setSiteFilter] = useState<string | null>(null)
  /** 用户主动点了「分类目录」：这时不自动选分类，让他自己挑 */
  const [catalogOpen, setCatalogOpen] = useState(false)
  /** 分类浏览的结果用「只有标题」的紧凑列表显示（图片要加载，翻页时慢，标题更快扫） */
  const [titleOnly, setTitleOnly] = useState(() =>
    Boolean(readPref<boolean>('tvbox.browseTitleOnly', false))
  )
  useEffect(() => {
    void hydratePrefs().then(() => setTitleOnly(Boolean(readPref<boolean>('tvbox.browseTitleOnly', false))))
  }, [])
  const switchView = (only: boolean): void => {
    setTitleOnly(only)
    writePref('tvbox.browseTitleOnly', only)
  }
  /** 已经发起过的关键词，避免 URL 变化重复触发 */
  const lastRun = useRef('')

  const usable = useMemo(
    () => sites.filter((s) => s.enabled && s.searchable && !s.unsupported),
    [sites]
  )

  // 顶部搜索框进来时自动开搜；没有关键词时进分类目录
  useEffect(() => {
    if (!wdParam || !usable.length) return
    if (lastRun.current === wdParam) return
    lastRun.current = wdParam
    setSiteFilter(null)
    void runSearch(wdParam)
  }, [wdParam, usable.length, runSearch])

  // 目录是懒加载的：第一次进没有关键词的页面时拉一次，之后复用
  useEffect(() => {
    if (wdParam) return
    if (categories.length || categoriesLoading) return
    void loadCategories()
  }, [wdParam, categories.length, categoriesLoading, loadCategories])

  // 进页面就直接是三行筛选：默认落到第一个大类（电影）。
  // 不选「全部」——那要把该大类下每个子分类都查一遍，慢得多。
  const autoPicked = useRef('')
  useEffect(() => {
    if (wdParam || catalogOpen) return
    if (browse.bucket || browse.running || !categories.length) return
    const first = categories[0]
    if (autoPicked.current === first.name) return
    autoPicked.current = first.name
    const sub = first.subs.length > 1 ? first.subs[0].name : ''
    void browseCategory(first.name, sub)
  }, [wdParam, catalogOpen, browse.bucket, browse.running, categories, browseCategory])

  // 从「搜索结果」切回「分类目录」时把上一次的搜索结果收掉
  const hadWd = useRef('')
  useEffect(() => {
    const previous = hadWd.current
    hadWd.current = wdParam
    if (wdParam || !previous) return
    lastRun.current = ''
    clearSearch()
    setSiteFilter(null)
  }, [wdParam, clearSearch])

  const isBrowsing = !wdParam
  const source = isBrowsing ? browse.results : search.results

  // 分类浏览翻页时把「已经上屏的顺序」交给合并函数，否则新一页里和前面同名的条目
  // 会让那一组多出一个源、按源数排序时整块跳到最前面，看起来就是「一翻页全部刷新」。
  //
  // 名次表由下面的 effect 维护；键对不上（刚换完分类）就不给提示。
  const orderRef = useRef<{ key: string; map: Map<string, number>; seq: number }>({
    key: '',
    map: new Map(),
    seq: 0
  })
  // runAt 让「同一个分类再点一次」也换一把新钥匙，从而重建名次表；
  // 只靠 bucket::sub 的话再点一次是同一个键，会沿用上一轮的旧名次。
  const orderKey = `${browse.bucket}::${browse.sub}::${browse.runAt}`
  // 第一页也传：边取边显示时，新回来的站点只能把新片子追加在后面，
  // 已经上屏的卡片不会被「源数变了」挤得满屏乱跳。
  const previousOrder =
    isBrowsing && orderRef.current.key === orderKey ? orderRef.current.map : undefined

  const { merged, hidden } = useMemo(
    () =>
      mergeResults(source, {
        keyword: isBrowsing ? '' : search.wd,
        filterCommentary,
        previousOrder
      }),
    [source, isBrowsing, search.wd, filterCommentary, previousOrder]
  )

  // 维护名次表。第一页（或换分类）时整个重建 —— 那一轮的排序就是标准排序，拿它当基准；
  // 之后只往里追加新名字，所以名次只增不改。
  //
  // 这里必须「重建」而不是「只追加」：同一个分类再点一次时 orderKey 根本没变，
  // 只看 key 会沿用上一轮留下的名次，翻页时照样按旧名次重排。
  useEffect(() => {
    const order = orderRef.current
    if (order.key !== orderKey) {
      order.key = orderKey
      order.map = new Map()
      order.seq = 0
    }
    for (const v of merged) {
      const k = normalizeName(v.vod_name)
      if (!order.map.has(k)) order.map.set(k, order.seq++)
    }
  }, [merged, orderKey])

  const filtered = siteFilter ? merged.filter((v) => v.allSiteKeys.includes(siteFilter)) : merged
  // 分类浏览是「一屏一页」：按列表区域的宽高算出能放几张，一页就铺这几张。
  // 搜索态保持原来的整份列表往下滚，不受分页影响。
  // 一页就是源的一页，整页铺出来（标题模式下正好铺满一屏再往下滚一点）
  const visible = filtered

  const okSites = source.filter((r) => r.ok)
  const failedSites = source.filter((r) => !r.ok)
  const hitCount = okSites.reduce((sum, r) => sum + r.list.length, 0)

  /** 从某个分类退回目录列表（不清关键词，搜索态下这个按钮不出现） */
  function backToCatalog(): void {
    setCatalogOpen(true)
    clearBrowse()
  }

  function clearResults(): void {
    lastRun.current = ''
    clearSearch()
    setCatalogOpen(true)
    clearBrowse()
    setParams({}, { replace: true })
  }

  const busy = isBrowsing ? browse.running : search.running
  const progressTotal = search.total || usable.length

  // 状态栏跟着显示「正在聚合搜索「xx」3/9 个站点」
  useEffect(() => {
    if (isBrowsing) {
      if (browse.running) updateTask(`正在浏览分类 ${browse.done}/${browse.total || '…'} 个站点`)
      else endTask()
      return
    }
    if (search.running) {
      updateTask(`正在聚合搜索「${search.wd}」${search.done}/${progressTotal || '…'} 个站点`)
    } else {
      endTask()
    }
  }, [isBrowsing, browse.running, browse.done, browse.total, search.running, search.done, search.wd, progressTotal])

  // ---------- 一屏一页：按列表区域宽高量出「一屏能放几张」 ----------
  // 量的时候不看内容（内容多少取决于上一轮量出来的结果），只看容器：
  // 能用的高度 = 视口高 − 网格顶部 − 底部翻页条 − 一点呼吸空间。
  const gridRef = useRef<HTMLDivElement | null>(null)
  const CARD_MIN = 128
  const TITLE_COL_MIN = 320
  const TITLE_ROW_H = 33 // 32px 行高 + 1px 分割线
  /** 不同显示模式共用的量尺，量完写进 store 的 perScreen */
  const measure = useCallback((): void => {
    const el = gridRef.current
    if (!el) return
    const width = el.clientWidth || 0
    // 刚切换模式时容器可能还没排好，量到个很窄的中间值会把「一屏几张」算小，
    // 而算小之后内容变少、更难触发重新量，界面就一直是稀疏的。窄值直接忽略。
    if (width < 320) return
    const styles = getComputedStyle(el)
    const gapX = Number.parseFloat(styles.columnGap) || 16
    const gapY = Number.parseFloat(styles.rowGap) || 16
    const top = el.getBoundingClientRect().top
    const pagerH = document.querySelector('.pager')?.getBoundingClientRect().height ?? 48
    const availH = Math.max(32, window.innerHeight - top - pagerH - 12)
    if (titleOnly) {
      const cols = Math.max(1, Math.floor((width + gapX) / (TITLE_COL_MIN + gapX)))
      const rows = Math.max(1, Math.floor((availH + 1) / TITLE_ROW_H))
      setPerScreen(cols * rows)
      return
    }
    const cols = Math.max(1, Math.floor((width + gapX) / (CARD_MIN + gapX)))
    const cardW = (width - gapX * (cols - 1)) / cols
    // 行高优先量真实卡片（海报 2:3 + 两行标题 + 源标签，跟估算差得不少），
    // 一张都还没渲染出来时才退回按宽度估。
    const card = el.querySelector('.vod-card')
    const cardH = card ? card.getBoundingClientRect().height : 0
    // 海报 2:3（= 宽度 × 1.5）+ 两行标题与源标签 ≈ 78px
    const rowH = (cardH > 40 ? cardH : cardW * 1.5 + 78) + gapY
    const rows = Math.max(1, Math.floor((availH + gapY) / rowH))
    setPerScreen(cols * rows)
  }, [titleOnly, setPerScreen])

  useEffect(() => {
    if (!isBrowsing) return
    // 等一帧：刚切换模式时新容器还没量到真实高度
    let raf = 0
    const run = (): void => {
      raf = requestAnimationFrame(() => measure())
    }
    // 立刻量一次，再把两帧后的、100ms 后的各补一次：
    // 刚切模式时容器高度还没稳定，只量一次很容易拿到旧值
    measure()
    run()
    const timers = [80, 200, 450, 900].map((ms) => setTimeout(measure, ms))
    const el = gridRef.current
    if (!el) {
      return () => {
        cancelAnimationFrame(raf)
        timers.forEach(clearTimeout)
      }
    }
    const ro = new ResizeObserver(run)
    ro.observe(el)
    window.addEventListener('resize', run)
    return () => {
      cancelAnimationFrame(raf)
      timers.forEach(clearTimeout)
      ro.disconnect()
      window.removeEventListener('resize', run)
    }
  }, [isBrowsing, browse.bucket, browse.sub, browse.year, catalogOpen, titleOnly, measure])

  // 每换过一页/换过一屏都再量一次：字号、行数、翻页条高度都可能变
  useEffect(() => {
    if (!isBrowsing) return
    const t = setTimeout(measure, 60)
    return () => clearTimeout(t)
  }, [isBrowsing, browse.page, browse.loadingMore, browse.pageCount, measure])

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">{isBrowsing ? '分类浏览' : '聚合搜索'}</div>
          <div className="page-sub">
            {isBrowsing ? <BrowseSub /> : (
              `「${search.wd}」· ${okSites.length}/${progressTotal} 个站点有响应 · 命中 ${hitCount} 条 · 合并后 ${merged.length} 部${
                hidden ? ` · 已挡掉 ${hidden} 条解说` : ''
              }`
            )}
          </div>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              // 从详情页 / 专题页点片名进来时，返回就是回到原来那一页；没有历史就回首页
              if (window.history.length > 1) navigate(-1)
              else navigate('/')
            }}
            title="返回上一页"
          >
            <Icon name="chevron-left" size={13} /> 返回
          </button>
          {search.running ? (
            <span className="text-3 fs-13 hstack" style={{ gap: 8 }}>
              <span className="spin" />
              正在搜索 {search.done}/{progressTotal}
            </span>
          ) : null}
          {isBrowsing && browse.bucket ? (
            <button type="button" className="btn btn-sm" onClick={backToCatalog}>
              <Icon name="grid" size={13} /> 分类目录
            </button>
          ) : null}
          {!isBrowsing || browse.bucket ? (
            <button type="button" className="btn btn-sm" onClick={clearResults}>
              清空结果
            </button>
          ) : null}
          {isBrowsing ? (
            <span className="seg">
              <button
                type="button"
                className={`seg-item ${titleOnly ? '' : 'active'}`}
                onClick={() => switchView(false)}
              >
                <Icon name="grid" size={13} /> 海报
              </button>
              <button
                type="button"
                className={`seg-item ${titleOnly ? 'active' : ''}`}
                onClick={() => switchView(true)}
              >
                <Icon name="file" size={13} /> 标题
              </button>
            </span>
          ) : null}
          <button
            type="button"
            className={`chip ${filterCommentary ? 'active' : ''}`}
            title="隐藏「XX解说 / 一口气看完」这类和正片同名的二创短片"
            onClick={() => void updateSettings({ filterCommentary: !filterCommentary })}
          >
            <Icon name="filter" size={13} /> 过滤解说
            {hidden ? <span className="chip-count">{hidden}</span> : null}
          </button>
        </div>
      </div>

      {!usable.length ? (
        <EmptyState
          icon={<Icon name="screen-off" size={26} />}
          title="没有可用的影视源"
          desc="先到「影视源」页启用几个苹果CMS或网页规则类型的站点。需要 Spider 的站点在桌面端无法运行，会自动跳过。"
          actions={
            <Link className="btn btn-primary" to="/sites">
              前往影视源
            </Link>
          }
        />
      ) : null}

      {usable.length && isBrowsing && !browse.bucket ? (
        <CategoryBar
          categories={categories}
          loading={categoriesLoading}
          active={browse.bucket}
          onPick={(name) => {
            // 「全部」要把每个子分类都查一遍（电影就有 8 个），慢得多。
            // 所以点到多子分类的大类时先默认落在第一个子分类上，想全看再点「全部」。
            const bucket = categories.find((c) => c.name === name)
            void browseCategory(name, bucket && bucket.subs.length > 1 ? bucket.subs[0].name : '')
          }}
          onPickSub={(name, sub) => void browseCategory(name, sub)}
        />
      ) : null}

      {usable.length && isBrowsing && browse.bucket ? <SubBar /> : null}

      {usable.length && !isBrowsing ? (
        <div className="chips" style={{ marginBottom: 14 }}>
          <button
            type="button"
            className={`chip ${siteFilter === null ? 'active' : ''}`}
            onClick={() => setSiteFilter(null)}
          >
            全部站点
            <span className="chip-count">{merged.length}</span>
          </button>
          {source.map((r) => (
            <button
              key={r.siteKey}
              type="button"
              className={`chip ${siteFilter === r.siteKey ? 'active' : ''}`}
              onClick={() => setSiteFilter(siteFilter === r.siteKey ? null : r.siteKey)}
              title={r.ok ? `用时 ${r.ms}ms` : r.message}
            >
              <span className={`dot ${r.ok && r.list.length ? 'ok' : r.ok ? '' : 'bad'}`} />
              {r.siteName}
              <span className="chip-count">{r.list.length}</span>
            </button>
          ))}
        </div>
      ) : null}

      {usable.length && (busy || source.length) ? (
        visible.length && isBrowsing && titleOnly ? (
          <div className="title-list" ref={gridRef}>
            {visible.map((vod) => (
              <Link
                key={`${vod.siteKey}-${vod.vod_id}`}
                className="title-row"
                to={{
                  pathname: `/detail/${encodeURIComponent(vod.siteKey)}/${encodeURIComponent(vod.vod_id)}`
                }}
                title={vod.vod_name}
              >
                <span className="title-name">{vod.vod_name}</span>
                {vod.vod_remarks ? <span className="title-extra">{vod.vod_remarks}</span> : null}
                {vod.vod_score && Number(vod.vod_score) > 0 ? (
                  <span className="title-score">{vod.vod_score}</span>
                ) : null}
                <span className="title-site">{vod.siteName}</span>
              </Link>
            ))}
          </div>
        ) : visible.length ? (
          <div className="poster-grid" ref={gridRef}>
            {visible.map((vod) => (
              <VodCard key={`${vod.siteKey}-${vod.vod_id}`} vod={vod} />
            ))}
          </div>
        ) : (
          <EmptyState
            title={busy || (isBrowsing && browse.loadingMore) ? '正在加载…' : '这里还没有内容'}
            desc={
              busy || (isBrowsing && browse.loadingMore)
                ? isBrowsing && browse.total
                  ? `已返回 ${browse.done}/${browse.total} 个站点，结果会陆续出现。`
                  : '还有站点在返回数据，结果会陆续出现。'
                : isBrowsing
                  ? '换个分类试试，或者到「影视源」页测试站点是否可用。'
                  : '换个关键词试试，或者检查站点是否可用。'
            }
          />
        )
      ) : null}

      {isBrowsing && browse.bucket ? (
        <Pager
          page={Math.max(1, browse.page)}
          pageCount={Math.max(1, browse.pageCount)}
          loading={browse.loadingMore || browse.running}
          error={browse.error}
          onGo={(p) => void goToPage(p)}
          onPrefetch={prefetchPage}
        />
      ) : null}

      {!busy && source.length && failedSites.length ? (
        <details className="failed-sites">
          <summary>
            {failedSites.length} 个站点没有返回结果
            <span className="text-3 fs-12">（点开看原因）</span>
          </summary>
          <div className="list">
            {failedSites.map((r) => (
              <div className="list-row" key={r.siteKey}>
                <div className="list-row-main">
                  <div className="list-row-title">{r.siteName}</div>
                  <div className="list-row-sub">{r.message}</div>
                </div>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  )
}

/** 目录页的副标题：有多少站点在返回内容、已经回来几个 */
function BrowseSub(): JSX.Element {
  const categories = useApp((s) => s.categories)
  const browse = useApp((s) => s.browse)
  if (browse.bucket) {
    const bucket = categories.find((c) => c.name === browse.bucket)
    const picked = browse.sub
      ? (bucket?.subs.filter((s) => s.name === browse.sub) ?? [])
      : (bucket?.subs ?? [])
    const fromDir = new Set(picked.flatMap((s) => s.sites.map((x) => x.siteKey))).size
    // 目录里的站点数是缓存快照，实际这一页要问几个站点以主进程回的 total 为准
    const siteCount = browse.total || fromDir
    const loaded = browse.results.reduce((n, r) => n + (r.ok ? r.list.length : 0), 0)
    return (
      <>
        「{browse.bucket}
        {browse.sub ? ` · ${browse.sub}` : ''}」· 来自 {siteCount} 个站点 · 累计 {loaded} 条
        {browse.running ? (
          <span className="text-3">
            {' '}
            · 已返回 {browse.done}/{browse.total || siteCount} 个站点
          </span>
        ) : null}
      </>
    )
  }
  return <>按类型浏览各个影视源的内容，点一个分类或子分类开始；结果会边取边显示</>
}

const YEAR_OPTIONS: Array<{ key: string; label: string }> = [
  { key: '', label: '全部年份' },
  { key: '2026', label: '2026' },
  { key: '2025', label: '2025' },
  { key: '2024', label: '2024' },
  { key: '2023', label: '2023' },
  { key: '2022', label: '2022' },
  { key: 'older', label: '2021 及更早' }
]

/**
 * 三行筛选：大类一行、当前大类的子分类一行、上映年份一行。
 * 换大类不用回目录页。
 */
function SubBar(): JSX.Element | null {
  const categories = useApp((s) => s.categories)
  const browse = useApp((s) => s.browse)
  const browseCategory = useApp((s) => s.browseCategory)

  const bucket = categories.find((c) => c.name === browse.bucket)
  if (!bucket) return null

  const year = browse.year ?? ''
  const pick = (name: string, sub: string): void => void browseCategory(name, sub, year)

  return (
    <div className="browse-filters">
      <div className="chips filter-row bucket-bar">
        {categories.map((c) => (
          <button
            key={c.name}
            type="button"
            className={`chip ${c.name === browse.bucket ? 'active' : ''}`}
            onMouseEnter={() => warm(c.name, '', year)}
            onClick={() => pick(c.name, '')}
          >
            {c.name}
          </button>
        ))}
      </div>
      <div className="chips filter-row subs-bar">
        <button
          type="button"
          className={`chip ${browse.sub ? '' : 'active'}`}
          onMouseEnter={() => warm(bucket.name, '', year)}
          onClick={() => pick(bucket.name, '')}
        >
          全部
        </button>
        {bucket.subs.map((sub) => (
          <button
            key={sub.name}
            type="button"
            className={`chip ${browse.sub === sub.name ? 'active' : ''}`}
            title={sub.name}
            onMouseEnter={() => warm(bucket.name, sub.name, year)}
            onClick={() => pick(bucket.name, browse.sub === sub.name ? '' : sub.name)}
          >
            {sub.name}
          </button>
        ))}
      </div>
      <div className="chips filter-row year-bar">
        <span className="year-label">上映年份</span>
        {YEAR_OPTIONS.map((opt) => (
          <button
            key={opt.key || 'all'}
            type="button"
            className={`chip chip-sm ${year === opt.key ? 'active' : ''}`}
            onClick={() => void browseCategory(browse.bucket, browse.sub, opt.key)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  )
}

function CategoryBar({
  categories,
  loading,
  active,
  onPick,
  onPickSub
}: {
  categories: CategoryBucket[]
  loading: boolean
  active: string
  onPick: (name: string) => void
  /** 直接点某个子分类，跳过「大类 → 再选子分类」这一步 */
  onPickSub: (name: string, sub: string) => void
}): JSX.Element {
  if (loading && !categories.length) {
    return (
      <div className="cat-list">
        <span className="text-3 fs-13 hstack" style={{ gap: 8 }}>
          <span className="spin" /> 正在读取各站点的分类…
        </span>
      </div>
    )
  }
  if (!categories.length) {
    return (
      <div className="cat-list">
        <span className="text-3 fs-13">
          没有读到分类目录。只有苹果CMS类型的站点支持分类浏览，可以先到「影视源」页测试一下站点。
        </span>
      </div>
    )
  }
  // 默认就是一屏分类列表：一行一个大类，行内直接列出它的子分类，点哪个进哪个
  return (
    <div className="cat-list">
      {categories.map((c) => (
        <div className={`cat-row${active === c.name ? ' active' : ''}`} key={c.name}>
          <button
            type="button"
            className="cat-row-head"
            onMouseEnter={() => warm(c.name)}
            onClick={() => onPick(c.name)}
          >
            <span className="cat-name">{c.name}</span>
            <span className="cat-meta">
              {c.subs.length} 个子分类
            </span>
            <span className="cat-go">
              <Icon name="chevron-right" size={14} />
            </span>
          </button>
          <div className="cat-subs">
            {c.subs.map((sub) => (
              <button
                key={sub.name}
                type="button"
                className="chip chip-sm"
                title={sub.name}
                onMouseEnter={() => warm(c.name, sub.name)}
                onClick={() => onPickSub(c.name, sub.name)}
              >
                {sub.name}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * 页码条：上一页 / 页码 / 下一页。
 * 页码太多时只显示当前页附近的一段，两端用「1 …」「… 末页」收边。
 */
function Pager({
  page,
  pageCount,
  loading,
  error,
  onGo,
  onPrefetch
}: {
  page: number
  pageCount: number
  loading: boolean
  error?: string
  onGo: (page: number) => void
  onPrefetch?: (page: number) => void
}): JSX.Element {
  const nums: Array<number | '…'> = []
  const push = (n: number | '…'): void => {
    if (nums[nums.length - 1] !== n) nums.push(n)
  }
  const window = 2
  for (let n = 1; n <= pageCount; n++) {
    if (n === 1 || n === pageCount || Math.abs(n - page) <= window) push(n)
    else if (Math.abs(n - page) === window + 1) push('…')
  }

  return (
    <div className="pager">
      <button type="button" className="btn btn-sm" disabled={page <= 1 || loading} onClick={() => onGo(page - 1)}>
        <Icon name="chevron-left" size={13} /> 上一页
      </button>
      <div className="pager-nums">
        {nums.map((n, i) =>
          n === '…' ? (
            <span key={`gap-${i}`} className="text-3 fs-13 pager-gap">
              …
            </span>
          ) : (
            <button
              key={n}
              type="button"
              className={`pager-num ${n === page ? 'active' : ''}`}
              disabled={loading}
              onMouseEnter={() => onPrefetch?.(n)}
              onClick={() => onGo(n)}
            >
              {n}
            </button>
          )
        )}
      </div>
      <button
        type="button"
        className="btn btn-sm"
        disabled={page >= pageCount || loading}
        onMouseEnter={() => onPrefetch?.(page + 1)}
        onClick={() => onGo(page + 1)}
      >
        下一页 <Icon name="chevron-right" size={13} />
      </button>
      <span className="text-3 fs-13 hstack" style={{ gap: 6, marginLeft: 4 }}>
        {loading ? (
          <>
            <span className="spin" /> 正在加载第 {page} 页…
          </>
        ) : error ? (
          <span className="text-danger">第 {page} 页加载失败</span>
        ) : (
          `共 ${pageCount} 页`
        )}
      </span>
    </div>
  )
}
