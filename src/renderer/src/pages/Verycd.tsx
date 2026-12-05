import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/icons'
import { Poster } from '@/components/Poster'
import { useWatchedTitles } from '@/hooks/useWatched'
import { useApp } from '@/store/useApp'
import type { VerycdPage } from '@shared/types'

/**
 * VeryCD（电驴大全）：按站点自己的频道分（电影 / 电视剧 / 动漫 / 综艺），
 * 顺序就是站内最近更新。
 *
 * 每个频道站点上只有三页，所以不再做「一页一页翻」——进频道就让主进程把三页
 * 一次抓完合并成一份列表（站点限流，请求间隔 5 秒，首次大概十秒），
 * 之后整份列表缓存 6 小时，再进来就是秒开、滚到底也是全部内容。
 */

const CHANNELS: Array<{ key: string; label: string }> = [
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '电视剧' },
  { key: 'cartoon', label: '动漫' },
  { key: 'zongyi', label: '综艺' }
]

export function Verycd(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)

  const [channel, setChannel] = useState('movie')
  const [data, setData] = useState<VerycdPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const reqId = useRef(0)

  const key = channel
  const isWatched = useWatchedTitles()
  const items = (data?.items ?? []).filter((item) => !isWatched(item.title))

  const load = useCallback(
    async (force: boolean): Promise<void> => {
      const id = ++reqId.current
      setLoading(true)
      setError('')
      try {
        const next = await window.api.verycd.all(channel, force)
        if (id !== reqId.current) return
        setData(next)
        if (force) notify('VeryCD 已刷新', 'success')
      } catch (err) {
        if (id !== reqId.current) return
        setError((err as Error).message)
      } finally {
        if (id === reqId.current) setLoading(false)
      }
    },
    [channel, notify]
  )

  useEffect(() => {
    void load(false)
  }, [load])

  useEffect(
    () =>
      window.api.verycd.onUpdated((next) => {
        if (next.channel !== key) return
        setData(next)
      }),
    [key]
  )

  const pickChannel = (next: string): void => {
    if (next === channel) return
    setData(null)
    setChannel(next)
  }

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">VeryCD 资源</div>
          <div className="page-sub">
            来自 verycd.com，按站点自己的频道分，顺序是站内最近更新；点卡片去找播放源，右上角原页可以拿下载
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
            onClick={() => void window.api.openExternal('https://verycd.com/')}
          >
            <Icon name="external" size={13} /> VeryCD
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
        {CHANNELS.map((c) => (
          <button
            key={c.key}
            type="button"
            className={`chip${channel === c.key ? ' active' : ''}`}
            onClick={() => pickChannel(c.key)}
          >
            {c.label}
          </button>
        ))}
        {data ? (
          <span className="year-label">
            共 {items.length} 条
            {data.partial ? '（站点限流，只取到一部分）' : ' · 已全部载入'}
          </span>
        ) : null}
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">VeryCD 没取到内容</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && !data && loading ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">
            正在把 VeryCD 这个频道的所有页一次抓完…站点限流，请求要排队，大约十秒
          </div>
        </div>
      ) : null}

      {!error && data && items.length > 0 ? (
        <div className={`hot-grid${loading ? ' is-loading' : ''}`}>
          {items.map((item) => (
            <div className="hot-card db-card" key={item.id}>
              <button
                type="button"
                className="db-card-main"
                onClick={() => navigate(`/search?wd=${encodeURIComponent(item.title)}`)}
                title={`去找「${item.title}」的播放源`}
              >
                {item.cover ? (
                  <Poster src={item.cover} name={item.title} className="hot-poster" />
                ) : (
                  <div className="hot-poster hot-poster-ph">
                    <span className="hot-poster-ph-title">{item.title}</span>
                    <span className="hot-poster-ph-tag">VeryCD</span>
                  </div>
                )}
                {item.score ? <span className="hot-rate">{item.score}</span> : null}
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
              </button>
              <button
                type="button"
                className="hot-card-go db-card-link"
                title="打开 VeryCD 条目页"
                onClick={() => void window.api.openExternal(item.url)}
              >
                <Icon name="external" size={12} /> 原页
              </button>
            </div>
          ))}
        </div>
      ) : null}

    </div>
  )
}