import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Poster } from '@/components/Poster'
import { VodCard } from '@/components/VodCard'
import { useApp } from '@/store/useApp'
import { useWatchedTitles } from '@/hooks/useWatched'
import { relativeTime, watchPercent } from '@/utils/format'
import { Icon } from '@/components/icons'
import type { HomeSection } from '@shared/types'

/**
 * 首页只留三块：继续观看、电影最近更新、电视剧最近更新。
 *
 * 内容位来自配置源的 `home.sections`；主进程有 30 分钟缓存并落盘，
 * 冷启动直接铺上次的结果，后台刷新完再把新的推回来。
 */
export function Home(): JSX.Element {
  const history = useApp((s) => s.history)
  const home = useApp((s) => s.home)
  const homeLoading = useApp((s) => s.homeLoading)
  const homeLoaded = useApp((s) => s.homeLoaded)
  const loadHome = useApp((s) => s.loadHome)

  useEffect(() => {
    if (!homeLoaded && !homeLoading) void loadHome()
  }, [homeLoaded, homeLoading, loadHome])

  // 后台刷新完成时主进程会推一份新的过来，直接替换，不用用户手动刷新
  useEffect(() => {
    return window.api.home.onUpdate((sections) => {
      useApp.setState({ home: sections, homeLoaded: true, homeLoading: false })
    })
  }, [])

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">首页</div>
          <div className="page-sub">继续观看与各站点的最近更新</div>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={homeLoading}
            onClick={() => void loadHome(true)}
          >
            {homeLoading ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
          </button>
        </div>
      </div>

      {history.length ? (
        <div className="section">
          <div className="section-head">
            <div className="section-title">继续观看</div>
            <div className="section-more">
              <Link to="/library">全部记录 →</Link>
            </div>
          </div>
          <div className="continue-row">
            {history.slice(0, 6).map((group) => {
              const item = group.items[0]
              const pct = watchPercent(item)
              const to = `/play/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}`
              return (
                <Link className="continue-card" key={group.key} to={to}>
                  <div className="continue-poster">
                    <Poster src={item.pic ?? group.pic} name={group.name} />
                    <span className="continue-play">
                      <Icon name="play" size={16} />
                    </span>
                  </div>
                  <div className="continue-body">
                    <div className="continue-title truncate" title={group.name}>
                      {group.name}
                    </div>
                    <div className="continue-sub truncate">
                      {item.epName || `第 ${item.epIndex + 1} 集`} · {relativeTime(item.updatedAt)}
                      {group.items.length > 1 ? ` · ${group.items.length} 个源` : ''}
                    </div>
                    {pct !== null ? (
                      <div className="continue-bar" title={`已看 ${pct}%`}>
                        <span style={{ width: `${pct}%` }} />
                      </div>
                    ) : null}
                  </div>
                </Link>
              )
            })}
          </div>
        </div>
      ) : null}

      {home.map((section) => (
        <HomeRow section={section} key={section.key} />
      ))}

      {homeLoading && !home.length ? (
        <div className="section">
          <div className="section-head">
            <div className="section-title">正在读取各站点的最近更新…</div>
            <div className="section-more">
              <span className="text-3">第一次会慢一点，之后走缓存</span>
            </div>
          </div>
          <div className="home-row">
            {Array.from({ length: 6 }, (_, i) => (
              <div className="vod-card" key={i}>
                <span className="skeleton sk-poster" />
                <div className="vod-card-body">
                  <span className="skeleton sk-line" />
                  <span className="skeleton sk-line-short" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
/** 首页一行：按容器宽度铺满，点「换一批」往后翻一组 */
function HomeRow({ section }: { section: HomeSection }): JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  const [perRow, setPerRow] = useState(6)
  const [batch, setBatch] = useState(0)

  const CARD_W = 148

  useEffect(() => {
    const el = rowRef.current
    if (!el) return
    const measure = (): void => {
      const gap = Number.parseFloat(getComputedStyle(el).columnGap) || 20
      const width = el.clientWidth || 0
      if (!width) return
      setPerRow(Math.max(2, Math.floor((width + gap) / (CARD_W + gap))))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const isWatched = useWatchedTitles()
  const items = section.items.filter((vod) => !isWatched(vod.vod_name))
  const total = items.length
  const start = total ? (batch * perRow) % total : 0
  const shown = items.length
    ? Array.from({ length: Math.min(perRow, total) }, (_, i) => items[(start + i) % total])
    : []

  return (
    <div className="section">
      <div className="section-head">
        <div className="section-title">{section.title}</div>
        <div className="section-more">
          {section.error ? (
            <span className="text-3" title={section.error}>
              {section.error}
            </span>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              disabled={total <= perRow}
              onClick={() => setBatch((b) => b + 1)}
            >
              <Icon name="refresh" size={13} /> 换一批
            </button>
          )}
        </div>
      </div>
      {shown.length ? (
        <div className="home-row" ref={rowRef}>
          {shown.map((vod) => (
            <VodCard key={`${vod.siteKey}-${vod.vod_id}`} vod={vod} />
          ))}
        </div>
      ) : (
        <div className="home-row" ref={rowRef} />
      )}
    </div>
  )
}
