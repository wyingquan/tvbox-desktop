import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { AiStoryInput, AiSummaryResult } from '@shared/types'
import { Icon } from '@/components/icons'

interface Props {
  input: AiStoryInput
  hasKey: boolean
}

/**
 * 详情页的「AI 剧情分析」。
 *
 * 和播放页那套的区别：详情页手上没有视频，没法抽帧，所以只走纯文本一条路——
 * 把片名、类型、演职员、站点简介丢给 DeepSeek，让它写一份整部片子的剧情分析。
 * 每次都是用户点了才请求（自动调会白花钱）。
 *
 * 位置放在详情页是因为大部分人是「先看介绍决定要不要看」，这时候不需要选集。
 */
export function AiStory({ input, hasKey }: Props): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<AiSummaryResult | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  const run = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setCopied(false)
    try {
      setResult(await window.api.ai.story(input))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="section ai-story">
      <div className="section-head">
        <div className="section-title">
          <Icon name="sparkle" size={14} /> AI 剧情分析
        </div>
        {result ? (
          <div className="hstack">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                void navigator.clipboard.writeText(result.text).then(
                  () => setCopied(true),
                  () => setCopied(false)
                )
              }}
            >
              <Icon name="link" size={12} /> {copied ? '已复制' : '复制'}
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run()}>
              {busy ? <span className="spin" /> : <Icon name="refresh" size={12} />} 重新分析
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setResult(null)}>
              <Icon name="close" size={12} /> 收起
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !hasKey}
            onClick={() => void run()}
          >
            {busy ? <span className="spin" /> : <Icon name="sparkle" size={13} />}
            {busy ? '正在分析…' : '分析剧情'}
          </button>
        )}
      </div>

      {!hasKey ? (
        <div className="ai-story-hint">
          还没有配置 DeepSeek API Key，
          <Link to="/settings">去「设置 → AI 总结」</Link> 填一下就能用。
        </div>
      ) : null}

      {!result && !busy && hasKey && !error ? (
        <div className="ai-story-hint">
          点「分析剧情」让 DeepSeek 根据这部片子的片名、类型、演职员和简介写一份剧情梗概与看点，
          通常几秒就好。AI 生成的内容可能不准，只作参考。
        </div>
      ) : null}

      {error ? <div className="banner banner-danger">{error}</div> : null}

      {result ? (
        <>
          <div className="ai-story-text">{result.text}</div>
          <div className="ai-foot text-3 fs-12">
            {result.model} · 耗时 {(result.ms / 1000).toFixed(1)}s
            {result.usage ? ` · ${result.usage.total} tokens` : ''}
            <span className="ai-warn"> · AI 生成，可能不准，仅供参考</span>
          </div>
        </>
      ) : null}
    </div>
  )
}
