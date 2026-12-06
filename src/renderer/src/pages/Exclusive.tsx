import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/icons'
import { Poster } from '@/components/Poster'
import { useApp } from '@/store/useApp'
import { readList, writeList } from '@/hooks/useListCache'
import { beginRefresh, endRefresh } from '@/hooks/refreshBus'
import type { HotBoard, HotData, HotItem, HotPlatform } from '@shared/types'

/**
 * 独播资源：只列各正版平台自己标了「独播 / 出品」的影视内容，按网站分块。
 * 点一张卡就带着片名去分类浏览页聚合搜索播放源。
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

/** 接口里没有独播角标的正版平台，这里只给「专区入口」，不拿热播榜冒充独播 */
const PORTALS: Array<{ key: HotPlatform; label: string; note: string; link: string }> = [
  {
    key: 'tencent',
    label: '腾讯视频',
    note: '自制 / 独播专区（跳浏览器打开）',
    link: 'https://v.qq.com/channel/tv'
  },
  {
    key: 'youku',
    label: '优酷',
    note: '独播剧场（跳浏览器打开）',
    link: 'https://www.youku.com/'
  },
  {
    key: 'cctv',
    label: '央视',
    note: '央视网剧集专区（跳浏览器打开）',
    link: 'https://tv.cctv.com/'
  },
  {
    key: 'sohu',
    label: '搜狐视频',
    note: '搜狐自制 / 独播专区（跳浏览器打开）',
    link: 'https://tv.sohu.com/'
  }
]

function Section({ board, onPick }: { board: HotBoard; onPick: (item: HotItem) => void }): JSX.Element {
  return (
    <div className="section hot-board">
      <div className="section-head">
        <div className="section-title">
          <span className={`hot-dot hot-dot-${board.platform}`} />
          {board.label.replace(`${PLATFORM_NAME[board.platform]} · `, '')}
          <span className="hot-count">{board.items.length ? `${board.items.length} 条` : ''}</span>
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
                    独播 · {PLATFORM_NAME[item.platform]}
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

export function Exclusive(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)
  const [data, setData] = useState<HotData | null>(() => readList<HotData>('exclusive'))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'all' | HotPlatform>('all')

  const load = useCallback(
    async (force: boolean, silent = false): Promise<void> => {
      if (silent) beginRefresh()
      setLoading(!readList<HotData>('exclusive'))
      setError('')
      try {
        const next = await window.api.exclusive.get(force)
        setData(next)
        writeList('exclusive', next)
        if (force && !silent) notify('独播资源已刷新', 'success')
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

  // 缓存先出，后台刷新完再推一版
  useEffect(
    () =>
      window.api.exclusive.onUpdated((next) => {
        setData(next)
        writeList('exclusive', next)
      }),
    []
  )

  const pick = useCallback(
    (item: HotItem): void => {
      navigate(`/search?wd=${encodeURIComponent(item.title)}`)
    },
    [navigate]
  )

  const byPlatform = useMemo(() => {
    const groups: Partial<Record<HotPlatform, HotBoard[]>> = {}
    for (const b of data?.boards ?? []) {
      const list = groups[b.platform] ?? (groups[b.platform] = [])
      list.push(b)
    }
    return groups
  }, [data])

  const order = useMemo(() => Object.keys(byPlatform) as HotPlatform[], [byPlatform])
  const total = useMemo(
    () => (data?.boards ?? []).reduce((n, b) => n + b.items.length, 0),
    [data]
  )
  const countOf = useCallback(
    (platform: HotPlatform): number =>
      (byPlatform[platform] ?? []).reduce((n, b) => n + b.items.length, 0),
    [byPlatform]
  )
  /** 顶部过滤：全部 = 有内容的站 + 只给入口的站；选了某站就只留它 */
  const tabs = useMemo(() => {
    const list: Array<{ key: 'all' | HotPlatform; label: string; count: number }> = [
      { key: 'all', label: '全部', count: total }
    ]
    for (const p of order) list.push({ key: p, label: PLATFORM_NAME[p], count: countOf(p) })
    for (const p of PORTALS) {
      if (byPlatform[p.key]) continue
      list.push({ key: p.key, label: p.label, count: 0 })
    }
    return list
  }, [order, total, countOf, byPlatform])

  const shownSites = useMemo(
    () => (tab === 'all' ? order : order.filter((p) => p === tab)),
    [tab, order]
  )
  const shownPortals = useMemo(
    () => (tab === 'all' ? PORTALS : PORTALS.filter((p) => p.key === tab)),
    [tab]
  )

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">独播资源</div>
          <div className="page-sub">
            各正版视频网站独占 / 自制的影视内容，按网站分类；点一张卡直接去找播放源
            {data
              ? ` · 共 ${total} 条 · 更新于 ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', {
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

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">独播资源没拉起来</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && loading && !data ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在拉各平台的独播内容…</div>
        </div>
      ) : null}

      <div className="hot-tabs">
        {tabs.map((t) => (
          <button
            type="button"
            key={t.key}
            className={`hot-tab${tab === t.key ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.key === 'all' ? null : <span className={`hot-dot hot-dot-${t.key}`} />}
            {t.label}
            <span className="hot-tab-count">{t.count || ''}</span>
          </button>
        ))}
      </div>

      {shownSites.map((platform) => (
        <div className="exclusive-site" key={platform}>
          <div className="exclusive-site-head">
            <span className={`hot-dot hot-dot-${platform}`} />
            <span className="exclusive-site-name">{PLATFORM_NAME[platform]}</span>
            <span className="exclusive-site-note">
              共 {byPlatform[platform]?.reduce((n, b) => n + b.items.length, 0) ?? 0} 部独播
            </span>
          </div>
          {(byPlatform[platform] ?? []).map((board) => (
            <Section key={board.key} board={board} onPick={pick} />
          ))}
        </div>
      ))}

      <div className="section" hidden={shownPortals.length === 0}>
        <div className="section-head">
          <div className="section-title">其它正版网站 · 独播专区</div>
        </div>
        <div className="portal-row">
          {shownPortals.map((p) => (
            <button
              type="button"
              className="portal-card"
              key={p.key}
              onClick={() => void window.api.openExternal(p.link)}
            >
              <span className={`hot-dot hot-dot-${p.key}`} />
              <span className="portal-name">{p.label}</span>
              <span className="portal-note">{p.note}</span>
              <Icon name="external" size={12} />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}