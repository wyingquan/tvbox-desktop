import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../components/icons'
import { Poster } from '../components/Poster'
import { hydratePrefs, readPref, writePref } from '@/hooks/usePrefs'
import {
  MATURE,
  MATURE_CATEGORIES,
  MATURE_TONE,
  type MatureCategory,
  type MatureRegion
} from '../data/mature'
import { beginTask, endTask, updateTask } from '@/store/activity'
import type { MatureAutoItem } from '@shared/types'

/**
 * 成人空间：限制级（R / NC-17 / 18+）主流影片。
 *
 * 和 80 后专题一样是手工片单，点一张卡按片名去本站片源聚合搜索。
 * 收的是院线片、影展片和正式发行的类型片，不含色情内容。
 */

const CATEGORIES: Array<MatureCategory | 'all'> = ['all', ...MATURE_CATEGORIES]
const REGIONS: Array<MatureRegion | 'all'> = ['all', '华语', '欧美', '日韩', '其他']

const REGION_LABEL: Record<string, string> = { all: '全部', 华语: '华语', 欧美: '欧美', 日韩: '日韩', 其他: '其他' }

export function Mature(): JSX.Element {
  const navigate = useNavigate()
  /** curated = 手工精编；auto = 按豆瓣题材标签自动铺开 */
  const [source, setSource] = useState<'curated' | 'auto'>('curated')
  const [auto, setAuto] = useState<MatureAutoItem[] | null>(null)
  const [autoLoading, setAutoLoading] = useState(false)
  const [autoError, setAutoError] = useState('')
  const [category, setCategory] = useState<MatureCategory | 'all'>('all')
  const [region, setRegion] = useState<MatureRegion | 'all'>('all')
  const [keyword, setKeyword] = useState('')
  const [posters, setPosters] = useState<Record<string, string>>({})
  const [view, setView] = useState<'poster' | 'list'>(() =>
    readPref<'poster' | 'list'>('tvbox:mature-view', 'poster') === 'list' ? 'list' : 'poster'
  )

  useEffect(() => {
    void hydratePrefs().then(() => {
      setView(readPref<'poster' | 'list'>('tvbox:mature-view', 'poster') === 'list' ? 'list' : 'poster')
    })
  }, [])

  const [grabbing, setGrabbing] = useState(false)
  const grabbingRef = useRef(false)
  const [grabbed, setGrabbed] = useState(0)
  /** 只补还没拿到图的那批，已有的不重抓 */
  const missing = useMemo(() => MATURE.filter((item) => !posters[item.name]), [posters])
  const grabAll = async (): Promise<void> => {
    if (grabbing || !missing.length) return
    setGrabbing(true)
    grabbingRef.current = true
    setGrabbed(0)
    const names = missing.map((item) => ({
      name: item.name,
      year: item.year,
      kind: 'film' as const,
      query: item.query
    }))
    beginTask(`正在补缺海报 0/${names.length}`, 2)
    try {
      for (let i = 0; i < names.length; i += 10) {
        const batch = names.slice(i, i + 10)
        updateTask(`正在补缺海报 ${Math.min(i + batch.length, names.length)}/${names.length}`, 2)
        try {
          const got = await Promise.race([
            window.api.nostalgia.posters(batch, true),
            new Promise<Record<string, string>>((resolve) => setTimeout(() => resolve({}), 20_000))
          ])
          if (got && Object.keys(got).length) setPosters((prev) => ({ ...prev, ...got }))
        } catch {
          /* 单批失败不影响后面的批次 */
        }
        setGrabbed(Math.min(i + batch.length, names.length))
      }
    } finally {
      setGrabbing(false)
      grabbingRef.current = false
      endTask(2)
    }
  }

  const switchView = (next: 'poster' | 'list'): void => {
    setView(next)
    writePref('tvbox:mature-view', next)
  }

  useEffect(() => {
    if (view !== 'poster') return
    let alive = true
    const names = MATURE.map((item) => ({
      name: item.name,
      year: item.year,
      kind: 'film' as const,
      query: item.query
    }))
    void (async () => {
      for (let i = 0; i < names.length; i += 8) {
        if (!alive || grabbingRef.current) return
        if (!grabbingRef.current) updateTask(`正在补海报 ${Math.min(i + 8, names.length)}/${names.length}`, 1)
        try {
          const got = await Promise.race([
            window.api.nostalgia.posters(names.slice(i, i + 8)),
            new Promise<Record<string, string>>((resolve) => setTimeout(() => resolve({}), 20_000))
          ])
          if (!alive) return
          if (got && Object.keys(got).length) setPosters((prev) => ({ ...prev, ...got }))
        } catch {
          /* 拿不到就用首字占位 */
        }
      }
      if (alive) endTask()
    })()
    return () => {
      alive = false
      endTask()
    }
  }, [view])

  const loadAuto = async (force = false): Promise<void> => {
    if (autoLoading) return
    setAutoLoading(true)
    setAutoError('')
    try {
      const res = await window.api.mature.auto(force)
      setAuto(res.items)
    } catch (err) {
      setAutoError((err as Error).message)
    } finally {
      setAutoLoading(false)
    }
  }

  useEffect(() => {
    if (source === 'auto' && !auto && !autoLoading) void loadAuto()
  }, [source, auto, autoLoading])

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: MATURE.length }
    for (const item of MATURE) map[item.category] = (map[item.category] ?? 0) + 1
    return map
  }, [])

  const autoCounts = useMemo(() => {
    const map: Record<string, number> = { all: auto?.length ?? 0 }
    for (const item of auto ?? []) map[item.category] = (map[item.category] ?? 0) + 1
    return map
  }, [auto])

  const autoList = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return (auto ?? []).filter((item) => {
      if (category !== 'all' && item.category !== category) return false
      if (!kw) return true
      return item.name.toLowerCase().includes(kw) || (item.meta ?? '').toLowerCase().includes(kw)
    })
  }, [auto, category, keyword])

  const list = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return MATURE.filter((item) => {
      if (category !== 'all' && item.category !== category) return false
      if (region !== 'all' && item.region !== region) return false
      if (!kw) return true
      return (
        item.name.toLowerCase().includes(kw) ||
        (item.alias ?? '').toLowerCase().includes(kw) ||
        item.desc.toLowerCase().includes(kw)
      )
    }).sort((a, b) => a.category.localeCompare(b.category, 'zh-Hans-CN') || b.year - a.year)
  }, [category, region, keyword])

  const go = (name: string): void => {
    navigate(`/search?wd=${encodeURIComponent(name)}`)
  }

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">成人空间</div>
          <div className="page-sub">
            限制级院线片与影展片：情欲、犯罪、心理、社会写实、邪典五个方向。精编 {MATURE.length} 部手工整理，
            另有按豆瓣题材标签自动聚合的扩展片单；只收正规发行的影片，不含色情内容，点一张卡按片名去本站片源找播放地址
          </div>
        </div>
        <div className="page-actions">
          <div className="chips" style={{ gap: 6 }}>
            <button
              type="button"
              className={`chip chip-sm${view === 'poster' ? ' active' : ''}`}
              onClick={() => switchView('poster')}
              title="海报墙"
            >
              <Icon name="grid" size={13} /> 海报
            </button>
            <button
              type="button"
              className={`chip chip-sm${view === 'list' ? ' active' : ''}`}
              onClick={() => switchView('list')}
              title="纯列表，不加载海报"
            >
              <Icon name="layers" size={13} /> 列表
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void grabAll()}
            disabled={grabbing || !missing.length}
            title="只补还没拿到海报的片子，已经有图的不会再抓"
          >
            <Icon name="refresh" size={13} />{' '}
            {grabbing
              ? `补缺中 ${grabbed}/${missing.length}`
              : missing.length
                ? `补缺海报 ${missing.length} 部`
                : '海报已齐'}
          </button>
          <div className="bili-add-input" style={{ width: 240 }}>
            <Icon name="search" size={14} />
            <input
              value={keyword}
              placeholder="搜片名 / 原名 / 关键词"
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="chips filter-row">
        <span className="year-label">片单</span>
        <button
          type="button"
          className={`chip chip-sm${source === 'curated' ? ' active' : ''}`}
          onClick={() => setSource('curated')}
        >
          精编 {MATURE.length} 部
        </button>
        <button
          type="button"
          className={`chip chip-sm${source === 'auto' ? ' active' : ''}`}
          onClick={() => setSource('auto')}
        >
          扩展片单{auto ? ` ${auto.length} 部` : ''}
        </button>
        {source === 'auto' ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={autoLoading}
            onClick={() => void loadAuto(true)}
            style={{ marginLeft: 6 }}
          >
            {autoLoading ? <span className="spin" /> : <Icon name="refresh" size={12} />} 重新拉取
          </button>
        ) : null}
      </div>

      <div className="chips filter-row">
        <span className="year-label">分类</span>
        {CATEGORIES.map((key) => (
          <button
            key={key}
            type="button"
            className={`chip chip-sm${category === key ? ' active' : ''}`}
            onClick={() => setCategory(key)}
          >
            {key === 'all' ? '全部' : key} {(source === 'auto' ? autoCounts[key] : counts[key]) ?? 0}
          </button>
        ))}
      </div>

      {source === 'curated' ? (
      <div className="chips filter-row">
        <span className="year-label">地区</span>
        {REGIONS.map((key) => (
          <button
            key={key}
            type="button"
            className={`chip chip-sm${region === key ? ' active' : ''}`}
            onClick={() => setRegion(key)}
          >
            {REGION_LABEL[key]}
          </button>
        ))}
        <span className="text-3 fs-12" style={{ marginLeft: 8 }}>
          共 {list.length} 部
        </span>
      </div>
      ) : null}

      {source === 'auto' ? (
        autoLoading && !auto ? (
          <div className="empty">
            <span className="spin" />
            <div className="empty-title">正在从豆瓣拉扩展片单</div>
            <div className="empty-sub">五个题材各取几页，第一次大概要二十秒，之后走缓存</div>
          </div>
        ) : autoError ? (
          <div className="empty">
            <Icon name="alert" size={22} />
            <div className="empty-title">扩展片单没拉起来</div>
            <div className="empty-sub">{autoError}</div>
            <button type="button" className="btn btn-sm" onClick={() => void loadAuto(true)}>
              重试
            </button>
          </div>
        ) : autoList.length === 0 ? (
          <div className="empty">
            <Icon name="search" size={22} />
            <div className="empty-title">这个条件下没有片子</div>
            <div className="empty-sub">换个分类或关键词试试</div>
          </div>
        ) : (
          <div className="nostalgia-grid">
            {autoList.map((item) => (
              <button
                type="button"
                className="nostalgia-card"
                key={item.id}
                onClick={() => go(item.name)}
                title={`去本站片源搜「${item.name}」`}
              >
                <div className="nostalgia-poster">
                  {item.cover ? (
                    <Poster src={item.cover} name={item.name} />
                  ) : (
                    <div
                      className="nostalgia-initial"
                      style={{ background: MATURE_TONE[item.category as MatureCategory] ?? '#475569' }}
                    >
                      {item.name.slice(0, 1)}
                    </div>
                  )}
                  {item.rate ? <span className="nostalgia-year-badge">{item.rate}</span> : null}
                  <span className="nostalgia-play">
                    <Icon name="search" size={16} />
                  </span>
                </div>
                <div className="nostalgia-body">
                  <div className="nostalgia-title" title={item.name}>
                    {item.name}
                  </div>
                  <div className="nostalgia-tags">
                    <span
                      className="nostalgia-tag"
                      style={{ background: MATURE_TONE[item.category as MatureCategory] ?? '#475569' }}
                    >
                      {item.category}
                    </span>
                  </div>
                  <div className="nostalgia-desc" title={item.meta}>
                    {item.meta ?? '豆瓣片单'}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )
      ) : list.length === 0 ? (
        <div className="empty">
          <Icon name="search" size={22} />
          <div className="empty-title">这个条件下没有片子</div>
          <div className="empty-sub">换个分类或地区试试</div>
        </div>
      ) : view === 'poster' ? (
        <div className="nostalgia-grid">
          {list.map((item) => (
            <button
              type="button"
              className="nostalgia-card"
              key={`${item.name}-${item.year}`}
              onClick={() => go(item.name)}
              title={`去本站片源搜「${item.name}」`}
            >
              <div className="nostalgia-poster">
                {posters[item.name] ? (
                  <Poster src={item.poster || posters[item.name]} name={item.name} />
                ) : (
                  <div
                    className="nostalgia-initial"
                    style={{ background: MATURE_TONE[item.category] ?? '#475569' }}
                  >
                    {item.name.slice(0, 1)}
                  </div>
                )}
                <span className="nostalgia-year-badge">{item.year}</span>
                <span className="nostalgia-play">
                  <Icon name="search" size={16} />
                </span>
              </div>
              <div className="nostalgia-body">
                <div className="nostalgia-title" title={item.name}>
                  {item.name}
                </div>
                {item.alias ? <div className="nostalgia-alias">{item.alias}</div> : null}
                <div className="nostalgia-tags">
                  <span className="nostalgia-tag" style={{ background: MATURE_TONE[item.category] }}>
                    {item.category}
                  </span>
                  <span className="nostalgia-tag ghost">{item.rating}</span>
                  <span className="nostalgia-tag ghost">{item.region}</span>
                </div>
                <div className="nostalgia-desc" title={item.desc}>
                  {item.desc}
                </div>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="nostalgia-list">
          {list.map((item) => (
            <button
              type="button"
              className="nostalgia-row"
              key={`${item.name}-${item.year}`}
              onClick={() => go(item.name)}
              title={`去本站片源搜「${item.name}」`}
            >
              <span className="nostalgia-row-year mono">{item.year}</span>
              <span className="nostalgia-row-main">
                <span className="nostalgia-row-title">
                  {item.name}
                  {item.alias ? <span className="nostalgia-row-alias">{item.alias}</span> : null}
                </span>
                <span className="nostalgia-row-desc">{item.desc}</span>
              </span>
              <span className="nostalgia-row-tags">
                <span className="nostalgia-tag" style={{ background: MATURE_TONE[item.category] }}>
                  {item.category}
                </span>
                <span className="nostalgia-tag ghost">{item.rating}</span>
                <span className="nostalgia-tag ghost">{item.region}</span>
              </span>
              <span className="nostalgia-row-go">
                <Icon name="search" size={12} /> 找源
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}