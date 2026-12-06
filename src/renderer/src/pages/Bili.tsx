import { useCallback, useEffect, useRef, useState } from 'react'
import type { BiliPage, BiliVideoItem } from '@shared/types'
import { Icon } from '../components/icons'
import { Poster } from '../components/Poster'
import { ExternalPlayerButton } from '../components/ExternalPlayerButton'
import { createArt } from '@/utils/artplayer'
import { useApp } from '../store/useApp'
import { readList, writeList } from '../hooks/useListCache'
import { beginRefresh, endRefresh } from '../hooks/refreshBus'
import { useWatchedTitles } from '../hooks/useWatched'

/** key 与主进程 BILI_ZONES 对齐；lib=true 表示走片库（可翻页），false 表示榜单 */
const ZONES: Array<[string, string, boolean]> = [
  ['movie', '电影', true],
  ['tv', '电视剧', true],
  ['bangumi', '番剧', true],
  ['guochuang', '国创', true],
  ['doc', '纪录片', true],
  ['variety', '综艺', true],
  ['hot', '全站热门', false],
  ['animation', '动画区', false],
  ['game', '游戏区', false],
  ['knowledge', '知识区', false]
]

const ORDERS: Array<[number, string]> = [
  [3, '追剧最多'],
  [2, '最多播放'],
  [4, '评分最高'],
  [1, '最新上线']
]

/** 秒数转「12:34」/「1:02:03」 */
function fmtDur(seconds?: number): string {
  if (!seconds || seconds <= 0) return ''
  const s = Math.round(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`
}

/** 页码窗口：当前页前后各 2 个，再加首尾 */
function pageList(page: number, last: number): number[] {
  const out = new Set<number>([1, last])
  for (let i = page - 2; i <= page + 2; i++) if (i >= 1 && i <= last) out.add(i)
  return [...out].sort((a, b) => a - b)
}

export function Bili(): JSX.Element {
  const notify = useApp((s) => s.notify)
  const [zone, setZone] = useState('movie')
  const [order, setOrder] = useState(3)
  const [page, setPage] = useState(1)
  const [data, setData] = useState<BiliPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const reqId = useRef(0)

  // 自己粘 BV 号收进来的单条视频
  const [myVideos, setMyVideos] = useState<BiliVideoItem[]>([])
  const [bvInput, setBvInput] = useState('')
  const [adding, setAdding] = useState(false)
  const [playing, setPlaying] = useState<{ title: string; url: string; poster?: string } | null>(null)
  const artHost = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    void window.api.bili
      .videos()
      .then(setMyVideos)
      .catch(() => undefined)
  }, [])

  const addVideo = async (): Promise<void> => {
    const text = bvInput.trim()
    if (!text) return
    setAdding(true)
    try {
      const item = await window.api.bili.addVideo(text)
      setMyVideos(await window.api.bili.videos())
      setBvInput('')
      notify(`已加入「${item.title}」`, 'success')
    } catch (err) {
      notify((err as Error).message, 'danger')
    } finally {
      setAdding(false)
    }
  }

  const dropVideo = async (bvid: string): Promise<void> => {
    await window.api.bili.removeVideo(bvid)
    setMyVideos(await window.api.bili.videos())
  }

  const playVideo = async (item: BiliVideoItem): Promise<void> => {
    try {
      const res = await window.api.bili.videoUrl(item.bvid)
      setPlaying({ title: item.title, url: res.url, poster: item.pic })
      if (res.quality) notify(`B站直链已拿到（${res.quality}P，游客清晰度）`, 'success')
    } catch (err) {
      notify(`取播放地址失败：${(err as Error).message}`, 'danger')
    }
  }

  // 弹层里的播放器跟着 playing 走：换视频重建，关掉销毁
  useEffect(() => {
    if (!playing) return
    const el = artHost.current
    if (!el) return
    const art = createArt(el, {
      url: playing.url,
      poster: playing.poster,
      referer: 'https://www.bilibili.com/',
      live: false
    })
    return () => {
      art.destroy()
    }
  }, [playing])

  const isLib = ZONES.find(([k]) => k === zone)?.[2] ?? false

  const load = useCallback(
    async (force: boolean, silent = false): Promise<void> => {
      if (silent) beginRefresh()
      const id = ++reqId.current
      const cacheKey = `bili:${zone}:${isLib ? order : 0}:${isLib ? page : 1}`
      const cached = readList<BiliPage>(cacheKey)
      if (cached && !force) setData(cached)
      setLoading(!cached)
      setError('')
      try {
        const next = await window.api.bili.get(zone, isLib ? page : 1, order, force)
        if (id !== reqId.current) return
        setData(next)
        writeList(cacheKey, next)
        if (force && !silent) notify('B站列表已刷新', 'success')
      } catch (err) {
        if (id !== reqId.current) return
        // 静默刷新失败就继续用缓存，别打断浏览；真没内容时才把错误亮出来
        if (!silent) setError((err as Error).message)
      } finally {
        if (silent) endRefresh()
        if (id === reqId.current) setLoading(false)
      }
    },
    [zone, page, order, isLib, notify]
  )

  useEffect(() => {
    void load(true, true)
  }, [load])

  const isWatched = useWatchedTitles()
  const items = (data?.items ?? []).filter((item) => !isWatched(item.title))

  const total = data?.total ?? 0
  const last = isLib ? Math.max(1, Math.ceil(total / 24)) : 1

  const open = (url: string): void => {
    void window.api.openExternal(url)
  }

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">B站导航</div>
          <div className="page-sub">
            来自 bilibili.com 的公开接口：电影 / 电视剧 / 番剧 / 国创 / 纪录片 / 综艺走整库片单（可翻页），其余是实时榜单；点一张卡直接在浏览器打开 B 站
            {data
              ? ` · 更新于 ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit'
                })}`
              : ''}
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" onClick={() => open('https://www.bilibili.com/')}>
            <Icon name="external" size={13} /> B站
          </button>
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load(true)}>
            {loading ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
          </button>
        </div>
      </div>

      <div className="bili-add-row">
        <div className="bili-add-input">
          <Icon name="link" size={14} />
          <input
            value={bvInput}
            placeholder="粘贴 B 站视频链接或 BV 号，例如 BV1mEcyeaEaZ"
            onChange={(e) => setBvInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void addVideo()
            }}
          />
        </div>
        <button type="button" className="btn btn-sm btn-primary" disabled={adding || !bvInput.trim()} onClick={() => void addVideo()}>
          {adding ? <span className="spin" /> : <Icon name="plus" size={13} />} 加入我的 B 站视频
        </button>
      </div>

      {myVideos.length > 0 ? (
        <div className="bili-mine">
          <div className="bili-mine-head">
            <span className="text-2 fs-13 fw-600">我加入的视频</span>
            <span className="text-3 fs-12">共 {myVideos.length} 条 · 点封面直接在应用里播（游客清晰度）</span>
          </div>
          <div className="bili-mine-grid">
            {myVideos.map((v) => (
              <div className="bili-mine-card" key={v.bvid}>
                <button type="button" className="bili-mine-cover" onClick={() => void playVideo(v)} title={`播放「${v.title}」`}>
                  {v.pic ? (
                    <Poster src={v.pic} name={v.title} className="bili-mine-poster" />
                  ) : (
                    <div className="hot-poster hot-poster-ph">
                      <span className="hot-poster-ph-title">{v.title}</span>
                      <span className="hot-poster-ph-tag">B站</span>
                    </div>
                  )}
                  {v.duration ? <span className="bili-mine-dur">{fmtDur(v.duration)}</span> : null}
                  <span className="bili-mine-play">
                    <Icon name="play" size={16} />
                  </span>
                </button>
                <div className="bili-mine-body">
                  <div className="bili-mine-title" title={v.title}>
                    {v.title}
                  </div>
                  <div className="bili-mine-meta">
                    {v.owner ? <span className="hot-card-note">UP：{v.owner}</span> : null}
                    <span className="text-3 fs-12 mono">{v.bvid}</span>
                  </div>
                  <div className="bili-mine-actions">
                    <button type="button" className="btn btn-sm" onClick={() => void playVideo(v)}>
                      <Icon name="play" size={12} /> 播放
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => open(`https://www.bilibili.com/video/${v.bvid}`)}
                    >
                      <Icon name="external" size={12} /> B站
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => void dropVideo(v.bvid)}
                      title="从我的列表里移除"
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="chips filter-row">
        {ZONES.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`chip chip-sm${zone === key ? ' active' : ''}`}
            onClick={() => {
              setZone(key)
              setPage(1)
              setData(null)
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {isLib ? (
        <div className="chips filter-row">
          <span className="year-label">排序</span>
          {ORDERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`chip chip-sm${order === value ? ' active' : ''}`}
              onClick={() => {
                setOrder(value)
                setPage(1)
                setData(null)
              }}
            >
              {label}
            </button>
          ))}
          {total ? (
            <span className="text-3 fs-12" style={{ marginLeft: 8 }}>
              共 {total} 部
            </span>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">B站列表没拉起来</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && !data && loading ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在取 B 站列表…</div>
        </div>
      ) : null}

      {!error && data && items.length > 0 ? (
        <div className={`hot-grid${loading ? ' is-loading' : ''}`}>
          {items.map((item) => (
            <button
              type="button"
              className="hot-card"
              key={item.id}
              onClick={() => open(item.url)}
              title={`在 B 站打开「${item.title}」`}
            >
              {item.cover ? (
                <Poster src={item.cover} name={item.title} className="hot-poster" />
              ) : (
                <div className="hot-poster hot-poster-ph">
                  <span className="hot-poster-ph-title">{item.title}</span>
                  <span className="hot-poster-ph-tag">B站</span>
                </div>
              )}
              {item.badge ? <span className="hot-rate">{item.badge}</span> : null}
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
                <Icon name="external" size={12} /> 打开
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {isLib && total > 0 ? (
        <div className="chips filter-row pager">
          <button
            type="button"
            className="chip chip-sm"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            上一页
          </button>
          {pageList(page, last).map((n) => (
            <button
              key={n}
              type="button"
              className={`chip chip-sm${page === n ? ' active' : ''}`}
              disabled={loading}
              onClick={() => setPage(n)}
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            className="chip chip-sm"
            disabled={page >= last || loading}
            onClick={() => setPage((p) => Math.min(last, p + 1))}
          >
            下一页
          </button>
          <span className="text-3 fs-12" style={{ marginLeft: 8 }}>
            第 {page} / {last} 页
          </span>
        </div>
      ) : null}

      {playing ? (
        <div className="bili-player-mask" role="dialog" aria-label="B站视频播放">
          <div className="bili-player-panel">
            <div className="bili-player-head">
              <span className="bili-player-title" title={playing.title}>
                {playing.title}
              </span>
              <div className="bili-player-tools">
                <ExternalPlayerButton
                  url={playing.url}
                  title={playing.title}
                  className="btn btn-sm"
                  label="外部播放器"
                />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPlaying(null)}>
                  <Icon name="close" size={14} /> 关闭
                </button>
              </div>
            </div>
            <div className="bili-player-body" ref={artHost} />
            <div className="bili-player-note">
              直链来自 B站游客接口（一般 720P，两小时内有效）；要 1080P+ 请在 B站登录后观看，或点「外部播放器」交给 IINA / VLC。
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
