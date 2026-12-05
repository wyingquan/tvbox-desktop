import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { CategoryPage, Vod } from '@shared/types'
import { Icon } from '@/components/icons'
import { Poster } from '@/components/Poster'
import { useApp } from '@/store/useApp'
import { readList, writeList } from '../hooks/useListCache'
import { useWatchedTitles } from '@/hooks/useWatched'

/**
 * 美日韩剧导航：不走第三方榜单，而是直接用本机已配的采集源，
 * 把「电视剧」大类下的 欧美 / 日本 / 韩国 / 泰国 四个子分类各铺一屏。
 * 好处是点开就有播放源，不用再去找；坏处是片名排版跟着各站走。
 */

const SUBS: Array<[string, string]> = [
  ['欧美', '美剧'],
  ['日本', '日剧'],
  ['韩国', '韩剧'],
  ['泰国', '泰剧'],
  ['香港', '港剧'],
  ['台湾', '台剧'],
  ['海外', '其他海外剧']
]

/** 年份筛选：空串=全部、四位数字=那一年、older=2020 及以前 */
const YEARS: Array<[string, string]> = [
  ['', '全部'],
  ['2026', '2026'],
  ['2025', '2025'],
  ['2024', '2024'],
  ['2023', '2023'],
  ['2022', '2022'],
  ['2021', '2021'],
  ['older', '2020 及以前']
]

interface Card extends Vod {
  siteLabel: string
}

export function Overseas(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)
  const isWatched = useWatchedTitles()

  const [sub, setSub] = useState('欧美')
  const [year, setYear] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<CategoryPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const reqId = useRef(0)

  const load = useCallback(
    async (nextSub: string, nextPage: number, nextYear: string): Promise<void> => {
      const id = ++reqId.current
      const cacheKey = `overseas:${nextSub}|${nextYear || 'all'}|${nextPage}`
      const cached = readList<CategoryPage>(cacheKey)
      if (cached) setData(cached)
      setLoading(!cached)
      setError('')
      try {
        const res = await window.api.category.browse('电视剧', nextSub, nextPage, nextYear)
        if (id !== reqId.current) return
        setData(res)
        writeList(cacheKey, res)
      } catch (err) {
        if (id !== reqId.current) return
        setError((err as Error).message)
      } finally {
        if (id === reqId.current) setLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    void load(sub, page, year)
  }, [load, sub, page, year])

  // 各站结果拍平 + 同名去重（同一部剧在几个站上都有，只留第一个）
  const cards = useMemo(() => {
    const seen = new Set<string>()
    const out: Card[] = []
    for (const site of data?.results ?? []) {
      if (!site.ok) continue
      for (const vod of site.list) {
        const name = vod.vod_name?.trim()
        if (!name || seen.has(name)) continue
        if (isWatched(name)) continue
        seen.add(name)
        out.push({ ...vod, siteLabel: site.siteName })
      }
    }
    return out
  }, [data, isWatched])

  const pageCount = data?.pageCount ?? 1

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">美日韩剧导航</div>
          <div className="page-sub">
            直接从本机的 {data?.results.length ?? 0} 个采集源里按地区和年份取剧集
            {year ? `（${year === 'older' ? '2020 及以前' : year} 年）` : ''}，点一张卡直接去找它的播放源
          </div>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading}
            onClick={() => {
              void load(sub, page, year)
              notify('已重新拉取', 'success')
            }}
          >
            {loading ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
          </button>
        </div>
      </div>

      <div className="chips filter-row">
        {SUBS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`chip${sub === key ? ' active' : ''}`}
            onClick={() => {
              setSub(key)
              setPage(1)
              setData(null)
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="chips filter-row db-row">
        <span className="year-label">年份</span>
        {YEARS.map(([key, label]) => (
          <button
            key={key || 'all'}
            type="button"
            className={`chip chip-sm${year === key ? ' active' : ''}`}
            onClick={() => {
              setYear(key)
              setPage(1)
              setData(null)
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">没拉到这一类的剧</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(sub, page, year)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && loading && !cards.length ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在从各站取{SUBS.find(([k]) => k === sub)?.[1]}…</div>
        </div>
      ) : null}

      {!error && !loading && data && cards.length === 0 ? (
        <div className="empty">
          <Icon name="info" size={22} />
          <div className="empty-title">这一类暂时没有未看过的</div>
          <div className="empty-sub">换个分类，或者去「影视源」页看看站点是否还活着</div>
        </div>
      ) : null}

      {cards.length > 0 ? (
        <div className={`hot-grid${loading ? ' is-loading' : ''}`}>
          {cards.map((item) => (
            <button
              type="button"
              className="hot-card"
              key={`${item.siteKey}-${item.vod_id}`}
              onClick={() => navigate(`/search?wd=${encodeURIComponent(item.vod_name)}`)}
              title={`去找「${item.vod_name}」的播放源`}
            >
              {item.vod_pic ? (
                <Poster src={item.vod_pic} name={item.vod_name} className="hot-poster" />
              ) : (
                <div className="hot-poster hot-poster-ph">
                  <span className="hot-poster-ph-title">{item.vod_name}</span>
                  <span className="hot-poster-ph-tag">{item.siteLabel}</span>
                </div>
              )}
              <div className="hot-card-body">
                <div className="hot-card-title" title={item.vod_name}>
                  {item.vod_name}
                </div>
                <div className="hot-card-meta">
                  <span className="hot-card-note">
                    {[item.vod_remarks, item.vod_year].filter(Boolean).join(' · ') || item.siteLabel}
                  </span>
                </div>
              </div>
              <span className="hot-card-go">
                <Icon name="search" size={12} /> 找源
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {cards.length > 0 && pageCount > 1 ? (
        <div className="pager">
          <button
            type="button"
            className="btn btn-sm"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <Icon name="chevron-left" size={13} /> 上一页
          </button>
          <span className="text-3">
            第 {page} / {pageCount} 页
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={page >= pageCount || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            下一页 <Icon name="chevron-right" size={13} />
          </button>
        </div>
      ) : null}
    </div>
  )
}
