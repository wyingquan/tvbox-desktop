import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { beginTask, endTask } from '@/store/activity'

interface CacheRow {
  scope: 'kv' | 'img' | 'list_cache'
  key: string
  bytes: number
  at: number
}

interface CacheOverview {
  dbPath: string
  dbBytes: number
  rows: CacheRow[]
  total: { rows: number; bytes: number }
  limit: number
  usage: { kv: number; img: number; list: number; total: number }
}

const MB = 1024 * 1024

/** 上限范围（MB），跟主进程 cacheQuota 的 clamp 保持一致 */
const MIN_MB = 100
const MAX_MB = 2048
const DEFAULT_MB = 500

/** 列宽默认值，可拖动调整并记住 */
type ColWidths = { size: number; time: number; type: number; op: number }
const DEFAULT_WIDTHS: ColWidths = { size: 92, time: 104, type: 88, op: 64 }
const WIDTH_KEY = 'cache-col-widths'

const SCOPE_LABEL: Record<CacheRow['scope'], string> = {
  kv: '功能缓存',
  img: '图片',
  list_cache: '列表'
}

/** 缓存文件大，key 名也长，统一按 KB / MB 显示 */
function size(bytes: number): string {
  if (!bytes) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(1)} MB`
  return `${(bytes / 1024 / MB).toFixed(2)} GB`
}

function when(at: number): string {
  if (!at) return '—'
  const diff = Date.now() - at
  if (diff < 60 * 1000) return '刚刚'
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
}

/** 缓存名翻成人话，不然满屏 catalog-cache / douban-cache 看不出是什么 */
const FRIENDLY: Record<string, string> = {
  'settings': '应用设置',
  'sites': '影视源列表',
  'sources': '订阅配置',
  'presets': '预置配置',
  'favorites': '收藏',
  'history': '观看历史',
  'blocklist': '黑名单',
  'ui-prefs': '界面偏好',
  'home-cache': '首页榜单',
  'hot-cache': '当前热播',
  'hot-poster-cache': '热播海报映射',
  'catalog-cache': '资源库整库',
  'douban-cache': '豆瓣电影列表',
  'douban-tags': '豆瓣分类标签',
  'bili-cache': 'B站导航数据',
  'actors-cache': '演员专题数据',
  'actor-bio-cache': '演员简介',
  'actor-photo-cache': '演员写真地址',
  'category-cache': '分类浏览结果',
  'category-trees': '分类目录树',
  'doc-cache': '纪录片',
  'exclusive-cache': '独播资源',
  'live-cache': '电视直播源',
  'live-health': '直播源可用性',
  'verycd-cache': 'VeryCD',
  'nostalgia-poster-cache': '80 后专题海报',
  'source-speed-cache': '片源测速结果',
  'bundled-sources': '内置配置'
}


/**
 * 排序按左侧导航的顺序来，跟用户在界面上看到的先后一致；
 * 同一功能的多份缓存（比如演员的简介 / 写真）挨在一起。
 */
const NAV_ORDER: string[] = [
  'home-cache',
  'hot-cache',
  'hot-poster-cache',
  'exclusive-cache',
  'doc-cache',
  'douban-cache',
  'douban-tags',
  'catalog-cache',
  'nostalgia-poster-cache',
  'bili-cache',
  'verycd-cache',
  'actors-cache',
  'actor-bio-cache',
  'actor-photo-cache',
  'category-cache',
  'category-trees',
  'live-cache',
  'live-health',
  'favorites',
  'history',
  'blocklist',
  'sites',
  'sources',
  'presets',
  'bundled-sources',
  'source-speed-cache',
  'settings',
  'ui-prefs'
]

function label(row: CacheRow): string {
  return row.scope === 'kv' ? (FRIENDLY[row.key] ?? row.key) : row.key
}

type SortKey = 'nav' | 'name' | 'size' | 'time' | 'type'

const DEFAULT_DIR: Record<Exclude<SortKey, 'nav'>, 1 | -1> = {
  name: 1,
  size: -1,
  time: -1,
  type: 1
}

function sortRows(rows: CacheRow[], key: SortKey, dir: 1 | -1): CacheRow[] {
  const list = [...rows]
  if (key === 'nav') return list.sort((a, b) => navRank(a) - navRank(b) || b.bytes - a.bytes)
  return list.sort((a, b) => {
    let diff = 0
    if (key === 'name') diff = label(a).localeCompare(label(b), 'zh-Hans-CN')
    else if (key === 'size') diff = a.bytes - b.bytes
    else if (key === 'time') diff = a.at - b.at
    else diff = SCOPE_LABEL[a.scope].localeCompare(SCOPE_LABEL[b.scope], 'zh-Hans-CN')
    // 同值时回落到导航顺序，避免每次刷新顺序乱跳
    return diff * dir || navRank(a) - navRank(b) || b.bytes - a.bytes
  })
}

function navRank(row: CacheRow): number {
  if (row.scope === 'img') return 1000
  if (row.scope === 'list_cache') return 1001
  const index = NAV_ORDER.indexOf(row.key)
  return index < 0 ? 900 : index
}

export function CachePanel(): JSX.Element {
  const [data, setData] = useState<CacheOverview | null>(null)
  const [busy, setBusy] = useState('')
  const [confirmAll, setConfirmAll] = useState(false)
  const [sortKey, setSortKey] = useState<SortKey>('nav')
  const [sortDir, setSortDir] = useState<1 | -1>(1)
  const [widths, setWidths] = useState<ColWidths>(DEFAULT_WIDTHS)
  const [limitMb, setLimitMb] = useState<number>(DEFAULT_MB)

  const load = useCallback(async (): Promise<void> => {
    try {
      setData(await window.api.cache.overview())
    } catch {
      setData(null)
    }
  }, [])

  useEffect(() => {
    void load()
    void (async () => {
      try {
        const prefs = await window.api.prefs.all()
        const saved = prefs?.[WIDTH_KEY] as Partial<ColWidths> | undefined
        if (saved) setWidths((w) => ({ ...w, ...saved }))
      } catch {
        /* 用默认列宽 */
      }
    })()
  }, [load])

  // 上限：拖动 / 输入先改本地值，停手再落库
  useEffect(() => {
    if (data?.limit) setLimitMb(Math.round(data.limit / MB))
  }, [data?.limit])

  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function queueLimit(mb: number): void {
    const next = Math.max(MIN_MB, Math.min(MAX_MB, Math.round(mb) || MIN_MB))
    setLimitMb(next)
    if (commitTimer.current) clearTimeout(commitTimer.current)
    commitTimer.current = setTimeout(() => {
      void changeLimit(next * MB)
    }, 450)
  }

  // 拖动列宽：改 grid 模板，松手存进 ui-prefs
  const dragRef = useRef<{ col: keyof ColWidths; startX: number; startW: number } | null>(null)

  function startResize(col: keyof ColWidths, e: React.MouseEvent): void {
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = { col, startX: e.clientX, startW: widths[col] }
    const move = (ev: MouseEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      const next = Math.max(44, Math.min(360, drag.startW + (ev.clientX - drag.startX)))
      setWidths((w) => ({ ...w, [drag.col]: Math.round(next) }))
    }
    const up = (): void => {
      dragRef.current = null
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      setWidths((w) => {
        void window.api.prefs.set({ [WIDTH_KEY]: w })
        return w
      })
    }
    document.body.style.cursor = 'col-resize'
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
  }

  async function clearRow(row: CacheRow): Promise<void> {
    setBusy(`${row.scope}:${row.key}`)
    beginTask(`正在清理缓存：${row.scope === 'kv' ? (FRIENDLY[row.key] ?? row.key) : row.key}`)
    try {
      setData((await window.api.cache.clear(row.scope, row.key)) as CacheOverview)
    } finally {
      setBusy('')
      endTask()
    }
  }

  async function clearAll(): Promise<void> {
    setBusy('all')
    beginTask('正在清空缓存')
    try {
      setData((await window.api.cache.clearAll()) as CacheOverview)
      setConfirmAll(false)
    } finally {
      setBusy('')
      endTask()
    }
  }

  const rows = useMemo(
    () => sortRows(data?.rows ?? [], sortKey, sortDir),
    [data, sortKey, sortDir]
  )

  const usage = data?.usage
  const limit = data?.limit ?? 0
  const used = usage?.total ?? data?.total.bytes ?? 0
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0
  const barClass = ratio >= 0.95 ? 'is-full' : ratio >= 0.75 ? 'is-warn' : ''

  async function changeLimit(bytes: number): Promise<void> {
    setBusy('limit')
    beginTask(`正在把缓存上限调整为 ${Math.round(bytes / MB)} MB`)
    try {
      setData((await window.api.cache.setLimit(bytes)) as CacheOverview)
    } finally {
      setBusy('')
      endTask()
    }
  }

  async function enforceNow(): Promise<void> {
    setBusy('enforce')
    beginTask('正在按上限整理缓存')
    try {
      setData((await window.api.cache.enforce()) as CacheOverview)
    } finally {
      setBusy('')
      endTask()
    }
  }

  function toggleSort(next: Exclude<SortKey, 'nav'>): void {
    if (sortKey === next) {
      setSortDir((d) => (d === 1 ? -1 : 1))
      return
    }
    setSortKey(next)
    setSortDir(DEFAULT_DIR[next])
  }

  function head(labelText: string, next: Exclude<SortKey, 'nav'>, cls: string): JSX.Element {
    const active = sortKey === next
    // 名称列占剩余宽度，不给拖拽手柄；大小 / 时间 / 类型可以拖
    const col = next === 'name' ? null : (next as keyof ColWidths)
    return (
      <span className="cache-head-cell">
        <button
          type="button"
          className={`cache-th ${cls}${active ? ' is-active' : ''}`}
          onClick={() => toggleSort(next)}
          title={active ? '再点一次切换升降序' : '按这一列排序'}
        >
          {labelText}
          <i className="cache-sort">{active ? (sortDir === 1 ? '↑' : '↓') : '↕'}</i>
        </button>
        {col ? (
          <i
            className="cache-resizer"
            title="拖动调整列宽（会记住）"
            onMouseDown={(e) => startResize(col, e)}
          />
        ) : null}
      </span>
    )
  }

  const gridStyle = {
    gridTemplateColumns: `minmax(0, 1fr) ${widths.size}px ${widths.time}px ${widths.type}px ${widths.op}px`
  }

  return (
    <section className="section">
      <div className="section-head">
        <div className="section-title">缓存数据</div>
        <div className="section-more">
          {data ? `${data.total.rows} 项 · 共 ${size(data.total.bytes)}` : '读取中…'}
        </div>
      </div>

      <div className="panel">
        <div className="hstack" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={Boolean(busy)}>
            <Icon name="refresh" size={13} /> 刷新
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void window.api.cache.reveal()}
            title={data?.dbPath ?? ''}
          >
            <Icon name="folder" size={13} /> 在 Finder 中显示
          </button>
          {confirmAll ? (
            <>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => void clearAll()}
                disabled={Boolean(busy)}
              >
                确认清空（不删设置/收藏/历史）
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setConfirmAll(false)}>
                取消
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-sm" onClick={() => setConfirmAll(true)}>
              <Icon name="trash" size={13} /> 清空缓存
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void enforceNow()}
            disabled={Boolean(busy)}
            title="按上限清掉最旧的图片和列表快照"
          >
            <Icon name="filter" size={13} /> 立即整理
          </button>
          <span className="fs-12 text-3 mono" style={{ marginLeft: 'auto' }}>
            {data ? `cache.db ${size(data.dbBytes)}` : ''}
          </span>
        </div>

        <div className="cache-quota">
          <span>缓存上限</span>
          <input
            type="range"
            className="cache-range"
            min={MIN_MB}
            max={MAX_MB}
            step={10}
            value={Math.max(MIN_MB, Math.min(MAX_MB, limitMb))}
            disabled={Boolean(busy)}
            onChange={(e) => queueLimit(Number(e.target.value))}
            title="拖动调整上限，超过后自动清最旧的图片和列表快照"
          />
          <span className="cache-limit-input">
            <input
              type="number"
              min={MIN_MB}
              max={MAX_MB}
              step={10}
              value={limitMb}
              disabled={Boolean(busy)}
              onChange={(e) => queueLimit(Number(e.target.value))}
              onBlur={() => queueLimit(limitMb)}
            />
            MB
          </span>
          <div className="cache-bar">
            <div className={`cache-bar-fill ${barClass}`} style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
          </div>
          <span className="mono fs-12">
            {size(used)} / {size(limit)}
          </span>
          {usage ? (
            <span className="fs-12 text-3">
              图片 {size(usage.img)} · 功能 {size(usage.kv)} · 列表 {size(usage.list)}
            </span>
          ) : null}
        </div>

        <div className="cache-table">
          <div className="cache-row cache-row-head" style={gridStyle}>
            {head('名称', 'name', 'cache-name')}
            {head('大小', 'size', 'cache-col-size')}
            {head('更新时间', 'time', 'cache-col-time')}
            {head('类型', 'type', 'cache-col-type')}
            <span className="cache-op" />
          </div>
          {rows.map((row) => {
            const id = `${row.scope}:${row.key}`
            return (
              <div className="cache-row" key={id} style={gridStyle}>
                <span className="cache-name" title={row.key}>
                  <span className="cache-title">{label(row)}</span>
                  {row.scope === 'kv' ? <i className="cache-key mono">{row.key}</i> : null}
                </span>
                <span className="cache-col-size mono">{size(row.bytes)}</span>
                <span className="cache-col-time">{when(row.at)}</span>
                <span className="cache-col-type">{SCOPE_LABEL[row.scope]}</span>
                <span className="cache-op">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void clearRow(row)}
                    disabled={Boolean(busy)}
                    title="只清这一项"
                  >
                    {busy === id ? '清理中…' : '清理'}
                  </button>
                </span>
              </div>
            )
          })}
          {!rows.length ? <div className="cache-empty">还没有缓存数据</div> : null}
        </div>

        <div className="fs-12 text-3" style={{ marginTop: 10, lineHeight: 1.8 }}>
          缓存全部存在 `cache.db`（SQLite）里：功能缓存是一功能一条，图片是二进制，列表是页面快照。
          清掉之后下次进页面会重新拉取；「设置 / 影视源 / 收藏 / 历史 / 黑名单 / 界面偏好」不会被
          「清空缓存」影响。
        </div>
      </div>
    </section>
  )
}