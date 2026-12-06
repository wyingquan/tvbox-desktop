import { useEffect, useState } from 'react'

interface PosterProps {
  src?: string
  name: string
  className?: string
}

/**
 * 海报图。
 *
 * 地址先交给主进程：主进程会带 Referer 把图拉下来、二进制存进 cache.db，
 * 再回一个 data URL。这样豆瓣 / B站 / 新浪那些防盗链图床不会掉成占位字，
 * 断网和源站挂了也能把海报墙铺满；第二次打开同一页不再打网络请求。
 * 主进程拿不到（图真的没了）时退回直连地址，直连再失败就显示首字兜底。
 */
export function Poster({ src, name, className = '' }: PosterProps): JSX.Element {
  const [failed, setFailed] = useState(false)
  const [cached, setCached] = useState('')
  const [direct, setDirect] = useState(false)

  // 兜底清洗：老缓存里的地址可能带 `#err#err` 之类尾巴，浏览器会当成无效 URL 直接失败
  const clean = src ? src.replace(/#.*$/, '') : ''

  useEffect(() => {
    setFailed(false)
    setCached('')
    setDirect(false)
    if (!clean) return
    let alive = true
    const timer = setTimeout(() => {
      if (alive) setDirect(true) // 主进程太慢就别让格子空着
    }, 9000)
    void (async () => {
      try {
        const data = await window.api.image.data(clean)
        if (!alive) return
        if (data) {
          setCached(data)
          window.clearTimeout(timer)
        } else {
          setDirect(true)
        }
      } catch {
        if (alive) setDirect(true)
      }
    })()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [clean])

  const usable = Boolean(clean) && !failed
  const finalSrc = cached || (direct ? clean : '')

  return (
    <div className={`poster ${className}`}>
      {usable && finalSrc ? (
        <img src={finalSrc} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />
      ) : usable ? (
        <span className="poster-skeleton" />
      ) : (
        <span className="poster-fallback">{(name || '?').trim().slice(0, 1)}</span>
      )}
    </div>
  )
}