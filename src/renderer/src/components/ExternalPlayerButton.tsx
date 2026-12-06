import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/icons'
import { useApp } from '@/store/useApp'
import type { HistoryItem, PlayerInfo } from '@shared/types'

/**
 * 「外部播放器」按钮。
 *
 * 以前是直接拿本机第一个播放器开，用户既看不到有哪些、也换不了。
 * 现在点开先列出扫到的播放器（名称 + 路径），点哪个用哪个；
 * 一个都没扫到就明确说「未找到可用的外部播放器」，并给一条去设置里填路径的路。
 */

interface Props {
  url: string
  title?: string
  className?: string
  label?: string
  /** 打开成功/失败后的回调，播放页用来记一条提示 */
  onDone?: (message: string, kind: 'success' | 'danger' | 'warn') => void
  /**
   * 给了就顺手写进观看历史：外部播放器的进度我们拿不到，
   * 只能记「什么时候看到哪一集」，position 交给主进程沿用旧值。
   */
  history?: Omit<HistoryItem, 'updatedAt' | 'position' | 'duration'>
}

const SOURCE_NOTE: Record<string, string> = {
  scan: '本机扫描',
  registry: '文件关联',
  manual: '设置指定'
}

export function ExternalPlayerButton({
  url,
  title = '',
  className = 'btn btn-sm',
  label = '外部播放器',
  onDone,
  history
}: Props): JSX.Element {
  const notify = useApp((s) => s.notify)
  const recordHistory = useApp((s) => s.recordHistory)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [players, setPlayers] = useState<PlayerInfo[] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [opening, setOpening] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)

  const scan = useCallback(async (): Promise<void> => {
    setScanning(true)
    try {
      setPlayers(await window.api.player.detect())
    } catch {
      setPlayers([])
    } finally {
      setScanning(false)
    }
  }, [])

  const toggle = useCallback((): void => {
    setOpen((prev) => {
      const next = !prev
      if (next && !players && !scanning) void scan()
      return next
    })
  }, [players, scanning, scan])

  // 点空白处 / 按 Esc 收起
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const launch = async (player: PlayerInfo): Promise<void> => {
    if (!url) return
    setOpening(player.path)
    try {
      // 采集站 CDN 会按地区拦人，直接丢给 IINA 只会弹「无法打开文件或流媒体」，
      // 看着像播放器坏了。开局先自己请求一小段，被硬拦截就直接说清楚。
      const probe = await window.api.player.probe(url)
      if (!probe.ok && probe.blocked) {
        notify(probe.reason ?? '这条线路打不开', 'danger')
        onDone?.(probe.reason ?? '这条线路打不开', 'danger')
        return
      }
      await window.api.player.open(url, title, player.path)
      const msg = `已交给外部播放器：${player.name}`
      if (history) {
        void recordHistory({ ...history, position: 0, duration: 0 }).catch(() => undefined)
      }
      notify(msg, 'success')
      onDone?.(msg, 'success')
      setOpen(false)
    } catch (err) {
      const msg = (err as Error).message
      notify(msg, 'danger')
      onDone?.(msg, 'danger')
    } finally {
      setOpening('')
    }
  }

  return (
    <div className="ext-player" ref={boxRef}>
      <button type="button" className={className} onClick={toggle} title="选择外部播放器打开">
        <Icon name="external" size={13} /> {label}
      </button>

      {open ? (
        <div className="ext-player-menu" role="menu">
          <div className="ext-player-menu-head">
            <span>选择外部播放器</span>
            <button
              type="button"
              className="ext-player-rescan"
              onClick={() => void scan()}
              title="重新扫描本机"
            >
              {scanning ? <span className="spin" /> : <Icon name="refresh" size={12} />}
            </button>
          </div>

          {scanning && !players ? (
            <div className="ext-player-empty">
              <span className="spin" /> 正在扫描本机播放器…
            </div>
          ) : null}

          {!scanning && players && players.length === 0 ? (
            <div className="ext-player-empty">
              <Icon name="alert" size={14} />
              <div>
                <div className="ext-player-empty-title">未找到可用的外部播放器</div>
                <div className="ext-player-empty-sub">
                  可以装一个 IINA / VLC / mpv，或者
                  <button
                    type="button"
                    className="ext-player-link"
                    onClick={() => {
                      setOpen(false)
                      navigate('/settings')
                    }}
                  >
                    去设置里手动填路径
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {players && players.length > 0
            ? players.map((player) => (
                <button
                  key={player.path}
                  type="button"
                  className="ext-player-item"
                  onClick={() => void launch(player)}
                  disabled={Boolean(opening)}
                >
                  <span className="ext-player-icon">
                    {opening === player.path ? <span className="spin" /> : <Icon name="play" size={12} />}
                  </span>
                  <span className="ext-player-main">
                    <span className="ext-player-name">
                      {player.name}
                      {player.source ? (
                        <span className="ext-player-tag">{SOURCE_NOTE[player.source] ?? player.source}</span>
                      ) : null}
                    </span>
                    <span className="ext-player-path" title={player.path}>
                      {player.path}
                    </span>
                  </span>
                </button>
              ))
            : null}
        </div>
      ) : null}
    </div>
  )
}