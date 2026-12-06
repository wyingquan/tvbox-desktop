import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/icons'
import { Poster } from '@/components/Poster'
import { useApp } from '@/store/useApp'
import { readList, writeList } from '../hooks/useListCache'
import { beginRefresh, endRefresh } from '../hooks/refreshBus'
import { useWatchedTitles } from '@/hooks/useWatched'
import type { HotBoard, HotData, HotItem, HotPlatform } from '@shared/types'

/**
 * 当前热播：把国内几大视频网站正在热播的内容搬进来，
 * 点一张卡就用应用里的采集源去搜它的播放源（跳到分类浏览页的搜索结果）。
 *
 * 榜单来自各平台的公开接口，主进程有 20 分钟缓存；任何一家挂了只影响它自己那块。
 */

const PLATFORMS: Array<{ key: HotPlatform | 'all'; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'iqiyi', label: '爱奇艺' },
  { key: 'tencent', label: '腾讯视频' },
  { key: 'youku', label: '优酷' },
  { key: 'mgtv', label: '芒果TV' },
  { key: 'cctv', label: '央视' },
  { key: 'sohu', label: '搜狐视频' }
]

const PLATFORM_NAME: Record<HotPlatform, string> = {
  iqiyi: '爱奇艺',
  tencent: '腾讯视频',
  youku: '优酷',
  mgtv: '芒果TV',
  cctv: '央视',
  bilibili: '哔哩哔哩',
  sohu: '搜狐视频'
}

type KindFilter = 'all' | 'movie' | 'tv'

function Board({ board, onPick }: { board: HotBoard; onPick: (item: HotItem) => void }): JSX.Element {
  // 看过的就不再出现在榜单里
  const isWatched = useWatchedTitles()
  const items = board.items.filter((item) => !isWatched(item.title))
  return (
    <div className="section hot-board">
      <div className="section-head">
        <div className="section-title">
          <span className={`hot-dot hot-dot-${board.platform}`} />
          {board.label}
          <span className="hot-count">{items.length ? `${items.length} 条` : ''}</span>
        </div>
        <div className="section-more">
          <a
            className="link-btn"
            onClick={() => void window.api.openExternal(board.link)}
            title="在浏览器里打开平台原页"
          >
            平台原页 <Icon name="external" size={12} />
          </a>
        </div>
      </div>

      {board.error ? (
        <div className="hot-error">
          <Icon name="alert" size={13} /> 这一块没拉起来：{board.error}
        </div>
      ) : (
        <div className="hot-grid">
          {board.items.map((item) => (
            <button
              type="button"
              className="hot-card"
              key={item.id}
              onClick={() => onPick(item)}
              title={`去找「${item.title}」的播放源`}
            >
              {item.cover ? (
                <Poster src={item.cover} name={item.title} className="hot-poster" />
              ) : (
                <div className="hot-poster hot-poster-ph">
                  <span className="hot-poster-ph-title">{item.title}</span>
                  <span className="hot-poster-ph-tag">{PLATFORM_NAME[item.platform]}</span>
                </div>
              )}
              <div className="hot-card-body">
                <div className="hot-card-title" title={item.title}>
                  {item.title}
                </div>
                <div className="hot-card-meta">
                  <span className={`hot-tag hot-tag-${item.platform}`}>
                    {PLATFORM_NAME[item.platform]}
                  </span>
                  {item.meta ? <span className="hot-card-note">{item.meta}</span> : null}
                </div>
                {item.pitch ? <div className="hot-card-pitch">{item.pitch}</div> : null}
              </div>
              <span className="hot-card-go">
                <Icon name="search" size={12} /> 找源
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function Hot(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)
  const [data, setData] = useState<HotData | null>(() => readList<HotData>('hot'))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [platform, setPlatform] = useState<HotPlatform | 'all'>('all')
  const [filter, setFilter] = useState<KindFilter>('all')

  const load = useCallback(
    async (force: boolean, silent = false): Promise<void> => {
      if (silent) beginRefresh()
      setLoading(!readList<HotData>('hot'))
      setError('')
      try {
        const next = await window.api.hot.get(force)
        setData(next)
        writeList('hot', next)
        if (force && !silent) notify('榜单已刷新', 'success')
      } catch (err) {
        // 静默刷新失败就继续用缓存，别打断浏览；真没内容时才把错误亮出来
        if (!silent) setError((err as Error).message)
      } finally {
        if (silent) endRefresh()
        setLoading(false)
      }
    },
    [notify]
  )

  // 有缓存也照样发一次请求：缓存立刻显示，网络结果回来后静默替换
  useEffect(() => {
    void load(true, true)
  }, [load])

  // 主进程补完海报会推一版新数据过来，就地替换
  useEffect(
    () =>
      window.api.hot.onUpdated((next) => {
        setData(next)
        writeList('hot', next)
      }),
    []
  )

  /** 点卡片：带着片名去分类浏览页，那边会自动开搜并把各站结果列出来 */
  const pick = useCallback(
    (item: HotItem): void => {
      navigate(`/search?wd=${encodeURIComponent(item.title)}`)
    },
    [navigate]
  )

  /** 每个平台一共多少条，显示在平台标签上 */
  const counts = useMemo(() => {
    const map: Partial<Record<HotPlatform, number>> = {}
    for (const b of data?.boards ?? []) {
      map[b.platform] = (map[b.platform] ?? 0) + b.items.length
    }
    return map
  }, [data])

  const boards = useMemo(() => {
    let all = data?.boards ?? []
    if (platform !== 'all') all = all.filter((b) => b.platform === platform)
    if (filter !== 'all') all = all.filter((b) => b.kind === filter || b.kind === 'mix')
    // 空板块、以及这一轮没拉到内容的板块都不占地方，页面只留有货的
    all = all.filter((b) => b.items.length > 0)
    return [...all].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'movie' ? -1 : 1))
  }, [data, platform, filter])

  const total = useMemo(() => boards.reduce((n, b) => n + b.items.length, 0), [boards])

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">当前热播</div>
          <div className="page-sub">
            爱奇艺 / 腾讯视频 / 优酷 / 芒果TV / 央视 / 搜狐视频 正在热播的内容，点一张卡直接去找播放源
            {data
              ? ` · 更新于 ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit'
                })}`
              : ''}
          </div>
        </div>
        <div className="page-actions">
          <div className="seg">
            {(
              [
                ['all', '全部'],
                ['movie', '电影'],
                ['tv', '电视剧']
              ] as Array<[KindFilter, string]>
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={`seg-item${filter === value ? ' active' : ''}`}
                onClick={() => setFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load(true)}>
            {loading ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
          </button>
        </div>
      </div>

      {/* 顶部平台切换 */}
      <div className="hot-tabs">
        {PLATFORMS.map((p) => (
          <button
            key={p.key}
            type="button"
            className={`hot-tab${platform === p.key ? ' active' : ''}`}
            onClick={() => setPlatform(p.key)}
          >
            {p.key === 'all' ? null : <span className={`hot-dot hot-dot-${p.key}`} />}
            {p.label}
            {p.key !== 'all' && counts[p.key] ? <span className="hot-tab-count">{counts[p.key]}</span> : null}
          </button>
        ))}
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">榜单没拉起来</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && loading && !data ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在从各平台拉榜单…</div>
        </div>
      ) : null}

      {!error && data && total === 0 ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">
            {platform === 'all' ? '各平台都没返回内容' : '这个平台暂时没有内容'}
          </div>
          <div className="empty-sub">换个平台看看，或者点刷新重试</div>
        </div>
      ) : null}

      {boards.map((board) => (
        <Board key={board.key} board={board} onPick={pick} />
      ))}
    </div>
  )
}