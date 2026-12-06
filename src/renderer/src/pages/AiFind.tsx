import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AiFindResult } from '@shared/types'
import { Icon } from '../components/icons'
import { Poster } from '../components/Poster'
import { useApp } from '../store/useApp'
import { readList, writeList } from '../hooks/useListCache'
import { beginTask, endTask, updateTask } from '../store/activity'

const EXAMPLES = [
  '小时候看过一个男主穿越成皇帝、身边太监很能打的剧',
  '一群人在密闭空间里被逐个杀掉，最后发现凶手就在里面',
  '国产剧，女主是律师，男主是她前夫，两个人在职场里互相针锋相对',
  '一部日本动画电影，讲一个女孩在乡下过暑假、遇到奇怪生物'
]

export function AiFind(): JSX.Element {
  const navigate = useNavigate()
  const notify = useApp((s) => s.notify)
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<AiFindResult | null>(null)
  const [error, setError] = useState('')
  // 主进程推过来的当前步骤，既显示在页面中间，也同步到底部状态栏
  const [step, setStep] = useState('')

  useEffect(() => {
    const off = window.api.ai.onStep((text) => {
      setStep(text)
      updateTask(`AI 找片 · ${text}`, 6)
    })
    return off
  }, [])

  const run = async (query: string): Promise<void> => {
    const q = query.trim()
    if (!q) {
      notify('先写一句你想找的片子是什么样的', 'info')
      return
    }
    setText(q)
    setLoading(true)
    setError('')
    setStep('第 1 步：把描述发给 AI，让它猜是哪几部片…')
    beginTask('AI 找片 · 第 1 步：把描述发给 AI，让它猜是哪几部片…', 6)
    try {
      const next = await window.api.ai.find(q)
      setResult(next)
      writeList(`aifind:${q}`, next)
    } catch (err) {
      const cached = readList<AiFindResult>(`aifind:${q}`)
      if (cached) {
        setResult(cached)
        notify('AI 这次没连上，先给你上次的结果', 'info')
      } else {
        setError((err as Error).message)
      }
    } finally {
      setLoading(false)
      endTask(6)
    }
  }

  return (
    <div className="page ai-find-page">
      <div className="page-head">
        <div>
          <div className="page-title">AI 找片</div>
          <div className="page-sub">
            用一句话描述你想找的片子（剧情、人物、场景、台词都行），AI 先猜是哪几部，再拿去本站片源里找播放地址
          </div>
        </div>
      </div>

      <div className="ai-find-box">
        <textarea
          className="ai-find-input"
          value={text}
          rows={3}
          placeholder="例：一部老港片，两个警察搭档，一个很能打一个嘴上不饶人，最后在码头决战"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void run(text)
          }}
        />
        <div className="ai-find-actions">
          <span className="text-3 fs-12">按 ⌘ + Enter 直接找</span>
          <button type="button" className="btn btn-primary btn-sm" disabled={loading} onClick={() => void run(text)}>
            {loading ? <span className="spin" /> : <Icon name="sparkle" size={13} />} 开始找
          </button>
        </div>
      </div>

      <div className="chips filter-row">
        <span className="year-label">试试</span>
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            className="chip chip-sm"
            disabled={loading}
            title={ex}
            onClick={() => void run(ex)}
          >
            {ex.length > 22 ? `${ex.slice(0, 22)}…` : ex}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="empty">
          <span className="spin" />
          <div className="empty-sub">{step || 'AI 在想是哪几部片子，再去各站找源…'}</div>
          <div className="empty-sub fs-12 text-3">步骤会实时显示在底部状态栏</div>
        </div>
      ) : null}

      {error && !loading ? (
        <div className="empty">
          <Icon name="alert" size={22} />
          <div className="empty-title">这次没找成</div>
          <div className="empty-sub">{error}</div>
          <button type="button" className="btn btn-sm" onClick={() => void run(text)}>
            重试
          </button>
        </div>
      ) : null}

      {result && !loading ? (
        <>
          <div className="ai-find-summary">
            按「{result.query}」找到 {result.items.length} 部可能对得上的
            {result.items.filter((i) => i.hits.length).length
              ? `，其中 ${result.items.filter((i) => i.hits.length).length} 部本站有源`
              : ''}
            <span className="text-3 fs-12">
              {' '}
              · 用时 {Math.round(result.ms / 1000)} 秒
              {result.phases
                ? `（猜片名 ${Math.round(result.phases.guess / 1000)}s + 找源 ${Math.round(result.phases.search / 1000)}s）`
                : ''}
            </span>
          </div>

          {result.note ? <div className="ai-find-note">{result.note}</div> : null}

          <div className="ai-find-list">
            {result.items.map((item) => (
              <div className="ai-find-card" key={`${item.title}-${item.year ?? ''}`}>
                <div className="ai-find-poster">
                  {item.hits[0]?.vodPic ? (
                    <Poster src={item.hits[0].vodPic} name={item.title} />
                  ) : (
                    <div className="poster poster-ph">
                      <span className="poster-ph-title">{item.title}</span>
                    </div>
                  )}
                </div>
                <div className="ai-find-body">
                  <div className="ai-find-title">
                    {item.title}
                    {item.year ? <span className="ai-find-year">{item.year}</span> : null}
                    {item.type ? <span className="ai-find-type">{item.type}</span> : null}
                  </div>
                  {item.reason ? <div className="ai-find-reason">{item.reason}</div> : null}
                  {item.hits.length ? (
                    <div className="ai-find-hits">
                      <span className="ai-find-hits-label">本站可看</span>
                      {item.hits.map((hit) => (
                        <button
                          key={`${hit.siteKey}-${hit.vodId}`}
                          type="button"
                          className="actor-work-chip"
                          title={`${hit.siteName} · ${hit.vodName}${hit.remarks ? ` · ${hit.remarks}` : ''}`}
                          onClick={() => navigate(`/detail/${hit.siteKey}/${hit.vodId}`)}
                        >
                          <Icon name="play" size={11} />
                          {hit.siteName}
                          {hit.remarks ? <span className="actor-work-year">{hit.remarks}</span> : null}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="ai-find-nohit">
                      本站没搜到源
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => navigate(`/search?wd=${encodeURIComponent(item.title)}`)}
                      >
                        去搜索页看看
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {!result && !loading && !error ? (
        <div className="empty">
          <Icon name="sparkle" size={24} />
          <div className="empty-title">描述一句就能找</div>
          <div className="empty-sub">越具体越好：年代、国家、主角身份、记得的某个情节</div>
        </div>
      ) : null}
    </div>
  )
}
