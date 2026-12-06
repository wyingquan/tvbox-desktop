import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { readList, writeList } from '../hooks/useListCache'
import { beginRefresh, endRefresh } from '../hooks/refreshBus'
import { Icon } from '@/components/icons'
import { Poster } from '@/components/Poster'
import type { ActorProfile, ActorTopic } from '@shared/types'

/**
 * 演员专题：按年龄段分组，每人一段介绍 + 参演作品。
 *
 * 「谁演了什么」来自本站抓到的片单（首页各站最近更新里的 vod_actor），点作品直接去找源；
 * 出生日期和介绍则是 AI 生成的，所以页面上标注了「仅供参考」。
 */
export function Actors(): JSX.Element {
  const navigate = useNavigate()
  const [data, setData] = useState<ActorTopic | null>(() => readList<ActorTopic>('actors'))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  /** 国家 / 地区和年龄是两个独立条件，可以同时选 */
  const [country, setCountry] = useState('all')
  const [age, setAge] = useState('all')
  const [openBio, setOpenBio] = useState<Record<string, boolean>>({})

  const load = useCallback(async (force: boolean, silent = false): Promise<void> => {
    if (silent) beginRefresh()
    setLoading(!readList<ActorTopic>('actors'))
    setError('')
    try {
      const next = await window.api.actors.get(force)
      setData(next)
      writeList('actors', next)
    } catch (err) {
      // 静默刷新失败就继续用缓存，别打断浏览；真没内容时才把错误亮出来
      if (!silent) setError((err as Error).message)
    } finally {
      if (silent) endRefresh()
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(true, true)
  }, [load])

  // 介绍是后台分批补的，每补完一批主进程就推一版新专题过来
  useEffect(
    () =>
      window.api.actors.onUpdated((next) => {
        setData(next)
        writeList('actors', next)
      }),
    []
  )

  const countryGroups = data?.groups ?? []
  const ageGroups = data?.ageGroups ?? []
  /** 选中某个国家后，年龄那一排只显示这个国家里的人 */
  const ageScope = useMemo(() => {
    const pool =
      country === 'all' ? countryGroups.flatMap((g) => g.actors) : countryGroups.find((g) => g.key === country)?.actors ?? []
    return pool
  }, [countryGroups, country])
  const shown = useMemo(
    () => ageScope.filter((actor) => age === 'all' || groupKeyOfAge(actor.age) === age),
    [ageScope, age]
  )

  return (
    <div className="page actors-page">
      <div className="page-head">
        <div>
          <div className="page-title">演员专题</div>
          <div className="page-sub">
            国家 / 地区和年龄两个条件可以叠着选；介绍与年龄由 AI 生成、仅供参考，作品来自本站片源，点一下直接去找播放源
            {data
              ? ` · 统计 ${data.vodCount} 部片、${data.total} 位演员 · 更新于 ${new Date(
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
        <span className="year-label">国家 / 地区</span>
        <button
          type="button"
          className={`chip chip-sm${country === 'all' ? ' active' : ''}`}
          onClick={() => {
            setCountry('all')
            setAge('all')
          }}
        >
          全部
          <span className="chip-count">{data?.total ?? 0}</span>
        </button>
        {countryGroups.map((g) => (
          <button
            key={g.key}
            type="button"
            className={`chip chip-sm${country === g.key ? ' active' : ''}`}
            onClick={() => {
              setCountry(g.key)
              setAge('all')
            }}
          >
            {g.label}
            <span className="chip-count">{g.actors.length}</span>
          </button>
        ))}
      </div>

      <div className="chips filter-row">
        <span className="year-label">年龄</span>
        <button
          type="button"
          className={`chip chip-sm${age === 'all' ? ' active' : ''}`}
          onClick={() => setAge('all')}
        >
          全部
          <span className="chip-count">{ageScope.length}</span>
        </button>
        {ageGroups.map((g) => {
          const n = ageScope.filter((a) => groupKeyOfAge(a.age) === g.key).length
          return (
            <button
              key={g.key}
              type="button"
              className={`chip chip-sm${age === g.key ? ' active' : ''}`}
              disabled={!n}
              onClick={() => setAge(g.key)}
            >
              {g.label}
              <span className="chip-count">{n}</span>
            </button>
          )
        })}
      </div>

      {error ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">没取到演员数据</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)}>
            重试
          </button>
        </div>
      ) : null}

      {!error && !data && loading ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">正在汇总各站演员，顺便让 AI 写介绍，第一次要几十秒…</div>
        </div>
      ) : null}

      {shown.length ? (
        <div className="actor-grid">
          {shown.map((actor) => (
            <ActorCard
              key={actor.name}
              actor={actor}
              open={!!openBio[actor.name]}
              onToggle={() => setOpenBio((prev) => ({ ...prev, [actor.name]: !prev[actor.name] }))}
              onPick={(title) => navigate(`/search?wd=${encodeURIComponent(title)}`)}
            />
          ))}
        </div>
      ) : null}

      {data && !shown.length && !loading ? (
        <div className="empty">
          <div className="empty-sub">这个分类下暂时没有演员</div>
        </div>
      ) : null}
    </div>
  )
}

/** 界面上按年龄 chip 过滤时，把周岁换回分组 key（和主进程的 AGE_GROUPS 对齐） */
function groupKeyOfAge(age?: number): string {
  if (age === undefined) return 'unknown'
  if (age < 20) return 'u20'
  if (age < 30) return '20'
  if (age < 40) return '30'
  if (age < 50) return '40'
  if (age < 60) return '50'
  return '60'
}

function ActorCard({
  actor,
  open,
  onToggle,
  onPick
}: {
  actor: ActorProfile
  open: boolean
  onToggle: () => void
  onPick: (title: string) => void
}): JSX.Element {
  const bio = actor.bio ?? ''
  const long = bio.length > 100
  return (
    <div className="actor-card">
      <div className="actor-top">
        <div className="actor-avatar">{actor.name.slice(0, 1)}</div>
        <div className="actor-id">
          <div className="actor-name">{actor.name}</div>
          <div className="actor-meta">
            {actor.country ? `${actor.country} · ` : ''}
            {actor.age !== undefined ? `${actor.age} 岁` : '年龄未知'}
            {actor.birth ? ` · ${actor.birth.replace(/-01-01$/, ' 年')}` : ''}
            <span className="actor-count">{actor.works.length} 部作品</span>
          </div>
        </div>
      </div>

      <div className={`actor-bio${open ? ' open' : ''}`}>
        {bio || '暂无介绍（AI 也不确定这位演员的资料）'}
      </div>
      {long ? (
        <button type="button" className="actor-bio-toggle" onClick={onToggle}>
          {open ? '收起' : '展开介绍'}
        </button>
      ) : null}

      {actor.photos?.length ? (
        <div className="actor-photos">
          {actor.photos.slice(0, 4).map((src) => (
            <div className="actor-photo" key={src}>
              <img src={src} alt={`${actor.name} 写真`} referrerPolicy="no-referrer" loading="lazy" />
            </div>
          ))}
        </div>
      ) : (
        <div className="actor-photo-empty">写真 / 剧照正在补…</div>
      )}

      <div className="actor-works">
        <span className="actor-works-label">作品</span>
        {actor.works.slice(0, 10).map((work) => (
          <button
            key={`${work.siteKey}-${work.vodId}`}
            type="button"
            className="actor-work-chip"
            title={`${work.title}${work.year ? ` (${work.year})` : ''} · 去找播放源`}
            onClick={() => onPick(work.title)}
          >
            {work.title}
            {work.year ? <span className="actor-work-year">{work.year}</span> : null}
          </button>
        ))}
      </div>
    </div>
  )
}
