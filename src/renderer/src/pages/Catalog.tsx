import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { CatalogClass, CatalogPage } from '@shared/types'
import { Icon } from '../components/icons'
import { endTask, updateTask } from '@/store/activity'
import { Poster } from '../components/Poster'
import { useApp } from '../store/useApp'
import { readList, writeList } from '../hooks/useListCache'
import { beginRefresh, endRefresh } from '../hooks/refreshBus'
import { useWatchedTitles } from '../hooks/useWatched'

/** 年份从小到大排，'' 表示全部 */
const YEARS = ['', '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018']

function pageList(page: number, last: number): number[] {
  const out = new Set<number>([1, last])
  for (let i = page - 2; i <= page + 2; i++) if (i >= 1 && i <= last) out.add(i)
  return [...out].sort((a, b) => a - b)
}

export function Catalog(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)
  const [classes, setClasses] = useState<CatalogClass[]>([])
  const [typeId, setTypeId] = useState(0)
  const [year, setYear] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<CatalogPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const reqId = useRef(0)

  useEffect(() => {
    void window.api.catalog.classes().then(setClasses).catch(() => undefined)
  }, [])

  const load = useCallback(
    async (force: boolean, silent = false): Promise<void> => {
      if (silent) beginRefresh()
      const id = ++reqId.current
      const cacheKey = `catalog:${typeId}|${year || 'all'}|${page}`
      const cached = readList<CatalogPage>(cacheKey)
      if (cached && !force) setData(cached)
      setLoading(!cached)
      setError('')
      if (!cached) updateTask(`正在取资源库片单（第 ${page} 页）`)
      try {
        const next = await window.api.catalog.get({ typeId, year, page, force })
        if (id !== reqId.current) return
        setData(next)
        writeList(cacheKey, next)
        if (force && !silent) notify('资源库已刷新', 'success')
      } catch (err) {
        if (id !== reqId.current) return
        // 静默刷新失败就继续用缓存，别打断浏览；真没内容时才把错误亮出来
        if (!silent) setError((err as Error).message)
      } finally {
        if (silent) endRefresh()
        if (id === reqId.current) {
          setLoading(false)
          endTask()
        }
      }
    },
    [typeId, year, page, notify]
  )

  useEffect(() => {
    void load(true, true)
  }, [load])

  const isWatched = useWatchedTitles()
  const items = (data?.items ?? []).filter((item) => !isWatched(item.title))
  const last = data?.pageCount ?? 1

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">资源库</div>
          <div className="page-sub">
            整库片单来自公开采集站，电影 / 剧集 / 综艺 / 动漫 / 短剧合计十几万条，可按分类、年份筛选和翻页；点一张卡按片名去本站片源里找播放地址
            {data
              ? ` · 共 ${data.total} 部${data.capped ? '（站方单筛选上限 5000）' : ''} · 更新于 ${new Date(
                  data.updatedAt
                ).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
              : ''}
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load(true)}>
            {loading ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
          </button>
        </div>
      </div>

      <div className="chips filter-row">
        <button
          type="button"
          className={`chip chip-sm${typeId === 0 ? ' active' : ''}`}
          onClick={() => {
            setTypeId(0)
            setPage(1)
            setData(null)
          }}
        >
          全部分类
        </button>
        {classes.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`chip chip-sm${typeId === c.id ? ' active' : ''}`}
            onClick={() => {
              setTypeId(c.id)
              setPage(1)
              setData(null)
            }}
          >
            {c.name}
          </button>
        ))}
      </div>

      <div className="chips filter-row">
        <span className="year-label">年份</span>
        {YEARS.map((y) => (
          <button
            key={y || 'all'}
            type="button"
            className={`chip chip-sm${year === y ? ' active' : ''}`}
            onClick={() => {
              setYear(y)
              setPage(1)
              setData(null)
            }}
          >
            {y || '全部'}
          </button>
        ))}
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">资源库没拉起来</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && !data && loading ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在取片单…</div>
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
              title={`${item.title} · 去本站片源里找播放地址`}
            >
              {item.pic ? (
                <Poster src={item.pic} name={item.title} className="hot-poster" />
              ) : (
                <div className="hot-poster hot-poster-ph">
                  <span className="hot-poster-ph-title">{item.title}</span>
                  <span className="hot-poster-ph-tag">资源库</span>
                </div>
              )}
              {item.score ? <span className="hot-rate">{item.score}</span> : null}
              <div className="hot-card-body">
                <div className="hot-card-title" title={item.title}>
                  {item.title}
                </div>
                <div className="hot-card-meta">
                  <span className="hot-card-note">
                    {[item.year, item.area, item.typeName].filter(Boolean).join(' · ')}
                  </span>
                  {item.remarks ? <span className="hot-card-tag">{item.remarks}</span> : null}
                </div>
              </div>
              <span className="hot-card-go">
                <Icon name="search" size={12} /> 找源
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {!error && data && items.length === 0 && !loading ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">这个筛选没有片</div>
          <div className="empty-sub">换个分类或年份试试</div>
        </div>
      ) : null}

      {data && data.items.length > 0 ? (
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
    </div>
  )
}
