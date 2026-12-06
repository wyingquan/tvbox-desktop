import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Icon } from '@/components/icons'
import { setBaseActivity } from '@/store/activity'

interface Snapshot {
  watched: number
  blocked: number
  cacheBytes: number
  todaySeconds: number
  activity: string
}

/** 左边导航在页面上的叫法，上报给主进程显示「正在干什么」 */
const PAGE_NAME: Array<[RegExp, string]> = [
  [/^\/play\//, '正在播放'],
  [/^\/detail\//, '正在看详情'],
  [/^\/search/, '正在搜索'],
  [/^\/$/, '正在看首页'],
  [/^\/hot/, '正在看当前热播'],
  [/^\/exclusive/, '正在看独播资源'],
  [/^\/doc/, '正在看纪录片'],
  [/^\/douban/, '正在看豆瓣电影'],
  [/^\/catalog/, '正在逛资源库'],
  [/^\/ai-find/, '正在用 AI 找片'],
  [/^\/nostalgia/, '正在逛 80 后专题'],
  [/^\/mature/, '正在逛成人空间'],
  [/^\/bili/, '正在逛 B 站导航'],
  [/^\/overseas/, '正在看美日韩剧'],
  [/^\/actors/, '正在看演员专题'],
  [/^\/live/, '正在看电视直播'],
  [/^\/library/, '正在看收藏与历史'],
  [/^\/sites/, '正在管理影视源'],
  [/^\/settings/, '正在改设置']
]

function bytes(n: number): string {
  if (!n) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function duration(sec: number): string {
  const total = Math.max(0, Math.round(sec))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (h) return `${h} 小时 ${m} 分`
  if (m) return `${m} 分钟`
  return `${total} 秒`
}

export function StatusBar(): JSX.Element {
  const location = useLocation()
  const [snap, setSnap] = useState<Snapshot | null>(null)
  // 本地即时文案：主进程每 10 秒才拉一次数字，等它回来太慢
  const [now, setNow] = useState('')
  const reported = useRef('')

  // 页面切换 → 上报「正在干什么」
  useEffect(() => {
    const path = location.pathname
    const hit = PAGE_NAME.find(([re]) => re.test(path))
    let text = hit ? hit[1] : '正在浏览'
    if (path.startsWith('/play/')) {
      const title = document.querySelector('.player-title, .detail-title')?.textContent?.trim()
      if (title) text = `正在播放《${title}》`
    }
    if (text !== reported.current) {
      reported.current = text
      setBaseActivity(text)
    }
    void window.api.status.get().then(setSnap).catch(() => undefined)
  }, [location.pathname])

  useEffect(() => {
    const on = (e: Event): void => setNow((e as CustomEvent<string>).detail)
    window.addEventListener('tvbox-activity', on)
    return () => window.removeEventListener('tvbox-activity', on)
  }, [])

  // 每 10 秒刷新一次数字（时长是实时累计的）
  useEffect(() => {
    let alive = true
    const pull = (): void => {
      void window.api.status
        .get()
        .then((s) => {
          if (alive) setSnap(s)
        })
        .catch(() => undefined)
    }
    pull()
    const timer = setInterval(pull, 10_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  return (
    <div className="status-bar" title="底部状态栏：统计存在 cache.db 里，跨重启保留">
      <span className="status-item">
        <Icon name="play" size={12} /> 看过 <b>{snap?.watched ?? '—'}</b> 部
      </span>
      <span className="status-dot">·</span>
      <span className="status-item">
        <Icon name="close" size={12} /> 加黑 <b>{snap?.blocked ?? '—'}</b> 部
      </span>
      <span className="status-dot">·</span>
      <span className="status-item">
        <Icon name="layers" size={12} /> 缓存 <b>{snap ? bytes(snap.cacheBytes) : '—'}</b>
      </span>
      <span className="status-dot">·</span>
      <span className="status-item">
        <Icon name="clock" size={12} /> 今日已用 <b>{snap ? duration(snap.todaySeconds) : '—'}</b>
      </span>
      <span className="status-now" title={now || (snap?.activity ?? '')}>
        {now || snap?.activity || '正在启动'}
      </span>
    </div>
  )
}
