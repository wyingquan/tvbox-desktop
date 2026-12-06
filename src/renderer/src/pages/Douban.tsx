import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/icons'
import { Poster } from '@/components/Poster'
import { useApp } from '@/store/useApp'
import { readList, writeList } from '../hooks/useListCache'
import { beginRefresh, endRefresh } from '../hooks/refreshBus'
import { useWatchedTitles } from '@/hooks/useWatched'
import type { DoubanPage } from '@shared/types'

/**
 * 豆瓣电影：分类口径照豆瓣自己的来——电影/电视剧、豆瓣标签、题材、年代。
 * 每张卡点进去都拿片名走聚合搜索，直接找能播的源。
 * 数据先读缓存，过期了后台再刷；封面是主进程转好的 data URL，不会掉图。
 */

const GENRES: Record<'movie' | 'tv', string[]> = {
  movie: [
    '剧情',
    '喜剧',
    '爱情',
    '动作',
    '科幻',
    '动画',
    '悬疑',
    '惊悚',
    '恐怖',
    '犯罪',
    '纪录片',
    '传记',
    '历史',
    '战争',
    '奇幻',
    '冒险',
    '家庭',
    '古装',
    '音乐',
    '运动'
  ],
  tv: [
    '剧情',
    '喜剧',
    '爱情',
    '科幻',
    '悬疑',
    '武侠',
    '古装',
    '家庭',
    '犯罪',
    '历史',
    '战争',
    '奇幻',
    '冒险',
    '恐怖',
    '传记',
    '动画'
  ]
}

const FALLBACK_TAGS: Record<'movie' | 'tv', string[]> = {
  movie: ['热门', '最新', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本'],
  tv: ['热门', '最新', '豆瓣高分', '国产剧', '美剧', '日剧', '韩剧', '纪录片', '日本动画']
}

function yearsOf(): string[] {
  const now = new Date().getFullYear()
  const out: string[] = []
  for (let y = now; y >= now - 11; y -= 1) out.push(String(y))
  return out
}

export function Douban(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)

  const [type, setType] = useState<'movie' | 'tv'>('movie')
  const [tag, setTag] = useState('热门')
  const [genre, setGenre] = useState('全部')
  const [year, setYear] = useState('全部')
  const [page, setPage] = useState(1)

  const [data, setData] = useState<DoubanPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // 豆瓣的列表接口不返回总数，只能靠“这页满了没”推断；先给出 5 个页码，
  // 翻到空页再回退一页，并把“最后一页”记下来，避免页码要一页页点亮。
  const [maxPage, setMaxPage] = useState<number | null>(null)
  const reqId = useRef(0)

  const query = useMemo(
    () => ({ type, tag, genre, year, page }),
    [type, tag, genre, year, page]
  )
  const key = `${type}|${tag}|${genre}|${year}|${page}`

  const load = useCallback(
    async (force: boolean, silent = false): Promise<void> => {
      if (silent) beginRefresh()
      const id = ++reqId.current
      const cacheKey = `douban:${type}|${tag}|${genre}|${year}|${page}`
      const cached = readList<DoubanPage>(cacheKey)
      if (cached && !force) setData(cached)
      setLoading(!cached)
      setError('')
      try {
        const next = await window.api.douban.get(query, force)
        if (id !== reqId.current) return
        if (next.items.length === 0 && query.page > 1) {
          setMaxPage(query.page - 1)
          setPage(query.page - 1)
          notify(`豆瓣这个筛选就到第 ${query.page - 1} 页`, 'info')
          return
        }
        if (!next.hasMore) setMaxPage(query.page)
        setData(next)
        writeList(cacheKey, next)
        if (force && !silent) notify('豆瓣已刷新', 'success')
      } catch (err) {
        if (id !== reqId.current) return
        // 静默刷新失败就继续用缓存，别打断浏览；真没内容时才把错误亮出来
        if (!silent) setError((err as Error).message)
      } finally {
        if (silent) endRefresh()
        if (id === reqId.current) setLoading(false)
      }
    },
    [query, notify, type, tag, genre, year, page]
  )

  useEffect(() => {
    void load(true, true)
  }, [load])

  useEffect(
    () =>
      window.api.douban.onUpdated((next) => {
        const nextKey = `${next.type}|${next.tag}|${next.genre}|${next.year}|${next.page}`
        if (nextKey !== key) return
        setData(next)
      }),
    [key]
  )

  const switchType = (next: 'movie' | 'tv'): void => {
    if (next === type) return
    setType(next)
    setTag('热门')
    setGenre('全部')
    setYear('全部')
    setPage(1)
    setMaxPage(null)
  }

  const pickFilter = (fn: () => void): void => {
    fn()
    setPage(1)
    setMaxPage(null)
  }

  const tags = data?.tags?.length ? data.tags : FALLBACK_TAGS[type]
  const majors = yearsOf()
  const isWatched = useWatchedTitles()
  const items = (data?.items ?? []).filter((item) => !isWatched(item.title))
  const nums = useMemo(() => {
    const upper = maxPage ? Math.min(maxPage, page + 2) : page + 2
    const list: number[] = []
    for (let n = Math.max(1, page - 2); n <= Math.max(page, upper); n += 1) list.push(n)
    return list
  }, [page, maxPage])

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">豆瓣电影</div>
          <div className="page-sub">
            来自 movie.douban.com，分类用豆瓣自己的口径（类型 / 标签 / 题材 / 年代），点一张卡直接去找播放源
            {data
              ? ` · 更新于 ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit'
                })}`
              : ''}
          </div>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void window.api.openExternal('https://movie.douban.com/')}
          >
            <Icon name="external" size={13} /> 豆瓣
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading}
            onClick={() => void load(true)}
          >
            {loading ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
          </button>
        </div>
      </div>

      <div className="chips filter-row">
        {(
          [
            ['movie', '电影'],
            ['tv', '电视剧']
          ] as Array<['movie' | 'tv', string]>
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`chip${type === k ? ' active' : ''}`}
            onClick={() => switchType(k)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="chips filter-row db-row">
        <span className="year-label">豆瓣标签</span>
        {['热门', ...tags.filter((t) => t !== '热门')].map((t) => (
          <button
            key={t}
            type="button"
            className={`chip chip-sm${tag === t ? ' active' : ''}`}
            onClick={() => pickFilter(() => setTag(t))}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="chips filter-row db-row">
        <span className="year-label">题材</span>
        {['全部', ...GENRES[type]].map((g) => (
          <button
            key={g}
            type="button"
            className={`chip chip-sm${genre === g ? ' active' : ''}`}
            onClick={() => pickFilter(() => setGenre(g))}
          >
            {g}
          </button>
        ))}
      </div>

      <div className="chips filter-row db-row">
        <span className="year-label">年代</span>
        {['全部', ...majors].map((y) => (
          <button
            key={y}
            type="button"
            className={`chip chip-sm${year === y ? ' active' : ''}`}
            onClick={() => pickFilter(() => setYear(y))}
          >
            {y}
          </button>
        ))}
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">豆瓣没拉起来</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && !data && loading ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在取豆瓣列表…</div>
        </div>
      ) : null}

      {!error && data && items.length === 0 ? (
        <div className="empty">
          <Icon name="info" size={22} />
          <div className="empty-title">这个组合豆瓣也没内容</div>
          <div className="empty-sub">换个标签、题材或年代试试</div>
        </div>
      ) : null}

      {!error && data && items.length > 0 ? (
        <div className={`hot-grid${loading ? ' is-loading' : ''}`}>
          {items.map((item) => (
            <button
              type="button"
              className="hot-card"
              key={item.id}
              onClick={() => navigate(`/search?wd=${encodeURIComponent(item.title)}`)}
              title={`去找「${item.title}」的播放源`}
            >
              {item.cover ? (
                <Poster src={item.cover} name={item.title} className="hot-poster" />
              ) : (
                <div className="hot-poster hot-poster-ph">
                  <span className="hot-poster-ph-title">{item.title}</span>
                  <span className="hot-poster-ph-tag">豆瓣</span>
                </div>
              )}
              {item.rate ? <span className="hot-rate">{item.rate}</span> : null}
              <div className="hot-card-body">
                <div className="hot-card-title" title={item.title}>
                  {item.title}
                </div>
                {item.meta ? (
                  <div className="hot-card-meta">
                    <span className="hot-card-note">{item.meta}</span>
                  </div>
                ) : null}
              </div>
              <span className="hot-card-go">
                <Icon name="search" size={12} /> 找源
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {(data?.items.length ?? 0) > 0 ? (
        <div className="pager">
          <button
            type="button"
            className="btn btn-sm"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <Icon name="chevron-left" size={13} /> 上一页
          </button>
          <div className="pager-nums">
            {nums.map((n) => (
              <button
                key={n}
                type="button"
                className={`pager-num${n === page ? ' active' : ''}`}
                disabled={loading}
                onClick={() => setPage(n)}
              >
                {n}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading || (maxPage !== null && page >= maxPage)}
            onClick={() => setPage((p) => p + 1)}
          >
            下一页 <Icon name="chevron-right" size={13} />
          </button>
        </div>
      ) : null}
    </div>
  )
}