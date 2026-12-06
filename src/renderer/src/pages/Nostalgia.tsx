import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../components/icons'
import { Poster } from '../components/Poster'
import { hydratePrefs, readPref, writePref } from '@/hooks/usePrefs'
import { NOSTALGIA, eraOf, type NostalgiaRegion } from '../data/nostalgia'
import { beginTask, endTask, updateTask } from '@/store/activity'

/**
 * 80 后专题：电视时代放过的那批动画片。
 *
 * 不接任何接口，片单是手工整理的（名字、开播年、当年在哪个台放、一句简介），
 * 点一张卡就按片名去本站片源里聚合搜索 —— 有源能直接看，没源也能看到「本站没搜到」。
 */

const REGIONS: Array<NostalgiaRegion | 'all'> = ['all', '国产', '日本', '欧美', '其他']
const ERAS = ['全部', '80年代', '90年代', '更早', '2000后'] as const

const REGION_LABEL: Record<string, string> = {
  all: '全部',
  国产: '国产',
  日本: '日本',
  欧美: '欧美',
  其他: '其他地区'
}

const REGION_TONE: Record<string, string> = {
  国产: '#c2410c',
  日本: '#1d4ed8',
  欧美: '#0f766e',
  其他: '#6d28d9'
}

export function Nostalgia(): JSX.Element {
  const navigate = useNavigate()
  const [region, setRegion] = useState<NostalgiaRegion | 'all'>('all')
  const [era, setEra] = useState<(typeof ERAS)[number]>('全部')
  const [keyword, setKeyword] = useState('')
  // 海报按批补：一路往后拉，主进程有 30 天缓存，第二次进页面基本秒出
  const [posters, setPosters] = useState<Record<string, string>>({})
  // 视图：海报墙 / 纯列表（不看图）。选过就记住，下次进来还是这个视图
  const [view, setView] = useState<'poster' | 'list'>(() =>
    readPref<'poster' | 'list'>('tvbox:nostalgia-view', 'poster') === 'list' ? 'list' : 'poster'
  )
  // 偏好是异步从 cache.db 灌回来的，灌完纠偏一次
  useEffect(() => {
    void hydratePrefs().then(() => {
      setView(readPref<'poster' | 'list'>('tvbox:nostalgia-view', 'poster') === 'list' ? 'list' : 'poster')
    })
  }, [])
  // 「抓取全部海报」：force 穿透缓存，把没有图的（甚至之前记成空的）重新扒一遍
  const [grabbing, setGrabbing] = useState(false)
  const grabbingRef = useRef(false)
  const [grabbed, setGrabbed] = useState(0)
  const grabAll = async (): Promise<void> => {
    if (grabbing) return
    setGrabbing(true)
    grabbingRef.current = true
    setGrabbed(0)
    const names = NOSTALGIA.map((item) => ({ name: item.name, year: item.year }))
    beginTask(`正在抓取海报 0/${names.length}`, 2)
    try {
      for (let i = 0; i < names.length; i += 10) {
        const batch = names.slice(i, i + 10)
        updateTask(`正在抓取海报 ${Math.min(i + batch.length, names.length)}/${names.length}`, 2)
        try {
          // 单批最多等 20 秒：某一批卡住也不要把整个抓取按钮锁死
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
    writePref('tvbox:nostalgia-view', next)
  }

  useEffect(() => {
    if (view !== 'poster') return
    let alive = true
    const names = NOSTALGIA.map((item) => ({ name: item.name, year: item.year }))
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
          /* 拿不到就继续用首字占位 */
        }
      }
      if (alive) endTask()
    })()
    return () => {
      alive = false
    }
  }, [view])

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: NOSTALGIA.length }
    for (const item of NOSTALGIA) map[item.region] = (map[item.region] ?? 0) + 1
    return map
  }, [])

  const list = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return NOSTALGIA.filter((item) => {
      if (region !== 'all' && item.region !== region) return false
      if (era !== '全部' && eraOf(item.year) !== era) return false
      if (!kw) return true
      return (
        item.name.toLowerCase().includes(kw) ||
        (item.alias ?? '').toLowerCase().includes(kw) ||
        item.desc.toLowerCase().includes(kw)
      )
    }).sort((a, b) => {
      // 八十年代首播的排最前，九十年代次之，2000 后再次之，七十年代及更早的重播片放最后
      const rank = (y: number): number => (y >= 1980 && y < 1990 ? 0 : y >= 1990 && y < 2000 ? 1 : y >= 2000 ? 2 : 3)
      return rank(a.year) - rank(b.year) || a.year - b.year
    })
  }, [region, era, keyword])

  const go = (name: string): void => {
    navigate(`/search?wd=${encodeURIComponent(name)}`)
  }

  return (
    <div className="page hot-page">
      <div className="page-head">
        <div>
          <div className="page-title">80 后专题</div>
          <div className="page-sub">
            那些年守着电视机等动画片的下午：央视一套、地方台、寒暑假重播，一共 {NOSTALGIA.length} 部（含更早的
            影院片与 2000 后接棒的续篇）；点一张卡按片名去本站片源找播放地址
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
            disabled={grabbing}
            title="忽略缓存，把还没拿到海报的片子重新抓一遍（豆瓣 → Bing 图片，年份对得上才用）"
          >
            <Icon name="refresh" size={13} />{' '}
            {grabbing ? `抓取中 ${grabbed}/${NOSTALGIA.length}` : '抓取全部海报'}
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
        <span className="year-label">产地</span>
        {REGIONS.map((key) => (
          <button
            key={key}
            type="button"
            className={`chip chip-sm${region === key ? ' active' : ''}`}
            onClick={() => setRegion(key)}
          >
            {REGION_LABEL[key]} {counts[key] ?? 0}
          </button>
        ))}
      </div>

      <div className="chips filter-row">
        <span className="year-label">年代</span>
        {ERAS.map((key) => (
          <button
            key={key}
            type="button"
            className={`chip chip-sm${era === key ? ' active' : ''}`}
            onClick={() => setEra(key)}
          >
            {key}
          </button>
        ))}
        <span className="text-3 fs-12" style={{ marginLeft: 8 }}>
          共 {list.length} 部
        </span>
      </div>

      {list.length === 0 ? (
        <div className="empty">
          <Icon name="search" size={22} />
          <div className="empty-title">这个条件下没有片子</div>
          <div className="empty-sub">换个产地或年代试试</div>
        </div>
      ) : (
        view === 'poster' ? (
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
                    <Poster src={posters[item.name]} name={item.name} />
                  ) : (
                    <div
                      className="nostalgia-initial"
                      style={{ background: REGION_TONE[item.region] ?? '#475569' }}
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
                    <span className="nostalgia-tag" style={{ background: REGION_TONE[item.region] }}>
                      {item.region}
                    </span>
                    {item.where ? <span className="nostalgia-tag ghost">{item.where}</span> : null}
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
                  <span className="nostalgia-tag" style={{ background: REGION_TONE[item.region] }}>
                    {item.region}
                  </span>
                  {item.where ? <span className="nostalgia-tag ghost">{item.where}</span> : null}
                </span>
                <span className="nostalgia-row-go">
                  <Icon name="search" size={12} /> 找源
                </span>
              </button>
            ))}
          </div>
        )
      )}
    </div>
  )
}