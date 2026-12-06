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
 * 纪录片专题：把爱奇艺 / 腾讯视频 / 央视 / 搜狐视频的纪录片频道汇成一页。
 * 每张卡点进去都带着片名走聚合搜索，直接找能播的源。
 */

const PLATFORM_NAME: Record<HotPlatform, string> = {
  iqiyi: '爱奇艺',
  tencent: '腾讯视频',
  youku: '优酷',
  mgtv: '芒果TV',
  cctv: '央视',
  bilibili: '哔哩哔哩',
  sohu: '搜狐视频'
}

function Board({ board, onPick }: { board: HotBoard; onPick: (item: HotItem) => void }): JSX.Element {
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
          <a className="link-btn" onClick={() => void window.api.openExternal(board.link)}>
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
          {items.map((item) => (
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

export function Doc(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)
  const [data, setData] = useState<HotData | null>(() => readList<HotData>('doc'))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [platform, setPlatform] = useState<HotPlatform | 'all'>('all')

  const load = useCallback(
    async (force: boolean, silent = false): Promise<void> => {
      if (silent) beginRefresh()
      setLoading(!readList<HotData>('doc'))
      setError('')
      try {
        const next = await window.api.doc.get(force)
        setData(next)
        writeList('doc', next)
        if (force && !silent) notify('纪录片已刷新', 'success')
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

  useEffect(
    () =>
      window.api.doc.onUpdated((next) => {
        setData(next)
        writeList('doc', next)
      }),
    []
  )

  const pick = useCallback(
    (item: HotItem): void => {
      navigate(`/search?wd=${encodeURIComponent(item.title)}`)
    },
    [navigate]
  )

  const counts = useMemo(() => {
    const map: Partial<Record<HotPlatform, number>> = {}
    for (const b of data?.boards ?? []) map[b.platform] = (map[b.platform] ?? 0) + b.items.length
    return map
  }, [data])

  const tabs = useMemo(() => {
    const list: Array<HotPlatform | 'all'> = ['all']
    for (const b of data?.boards ?? []) if (!list.includes(b.platform)) list.push(b.platform)
    return list
  }, [data])

  const boards = useMemo(() => {
    const all = data?.boards ?? []
    return all.filter((b) => b.items.length > 0 && (platform === 'all' || b.platform === platform))
  }, [data, platform])

  const total = useMemo(() => boards.reduce((n, b) => n + b.items.length, 0), [boards])

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">纪录片专题</div>
          <div className="page-sub">
            爱奇艺 / 腾讯视频 / 央视 / 搜狐视频 的纪录片，点一张卡直接去找播放源
            {data
              ? ` · 更新于 ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit'
                })}`
              : ''}
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load(true)}>
            {loading ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
          </button>
        </div>
      </div>

      <div className="hot-tabs">
        {tabs.map((key) => (
          <button
            key={key}
            type="button"
            className={`hot-tab${platform === key ? ' active' : ''}`}
            onClick={() => setPlatform(key)}
          >
            {key === 'all' ? null : <span className={`hot-dot hot-dot-${key}`} />}
            {key === 'all' ? '全部' : PLATFORM_NAME[key]}
            {key !== 'all' && counts[key] ? <span className="hot-tab-count">{counts[key]}</span> : null}
          </button>
        ))}
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">纪录片没拉起来</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && loading && !data ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在拉各平台的纪录片…</div>
        </div>
      ) : null}

      {!error && data && total === 0 ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">这个平台暂时没有内容</div>
          <div className="empty-sub">换个平台看看，或者点刷新重试</div>
        </div>
      ) : null}

      {boards.map((board) => (
        <Board key={board.key} board={board} onPick={pick} />
      ))}
    </div>
  )
}
