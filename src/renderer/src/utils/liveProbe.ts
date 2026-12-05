import Hls from 'hls.js'

/**
 * 批量「能不能真播」探针。
 *
 * 线路体检（main/services/liveHealth.ts）只验证清单能拿到、是 m3u8，
 * 但用户真正遇到的黑屏往往是另外两类原因：编码解不了（mp2/ac-3 音轨）、
 * 或者清单/分片慢到 hls.js 起不来。这里用和播放器完全相同的 hls.js 配置，
 * 真挂一个 <video> + MediaSource 去拉流，只有分片真的被 append 进缓冲才算通过。
 *
 * 通过 window.__tvboxProbe 暴露，供内部批量自检用；不影响正常播放路径。
 */
export interface ProbeResult {
  url: string
  ok: boolean
  ms: number
  height?: number
  videoCodec?: string
  audioCodec?: string
  reason?: string
}

export function probePlayable(url: string, timeoutMs = 20000): Promise<ProbeResult> {
  return new Promise<ProbeResult>((resolve) => {
    const started = performance.now()
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.style.cssText = 'position:fixed;left:-9999px;width:2px;height:2px;opacity:0'

    const hls = new Hls({
      maxBufferLength: 30,
      maxMaxBufferLength: 120,
      maxBufferSize: 20 * 1000 * 1000,
      lowLatencyMode: false,
      fragLoadingTimeOut: 20_000,
      fragLoadingMaxRetry: 3,
      levelLoadingTimeOut: 20_000,
      manifestLoadingTimeOut: 20_000,
      manifestLoadingMaxRetry: 3,
      manifestLoadingRetryDelay: 500,
      liveSyncDurationCount: 3
    })

    let done = false
    const finish = (ok: boolean, reason?: string): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      const level = hls.levels?.[0]
      const out: ProbeResult = {
        url,
        ok,
        ms: Math.round(performance.now() - started),
        height: level?.height,
        videoCodec: level?.videoCodec,
        audioCodec: level?.audioCodec,
        reason
      }
      try {
        hls.destroy()
      } catch {
        /* 忽略 */
      }
      video.remove()
      resolve(out)
    }

    const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs)

    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) finish(false, String(data.details))
    })

    // 只有分片真正进缓冲（等于 MSE 接受并解码了这段数据）才算能播
    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      if (video.buffered.length) finish(true)
    })
    // 个别源 FRAG_BUFFERED 不触发但画面已经能出，补一条兜底
    video.addEventListener('loadeddata', () => finish(true))
    video.addEventListener('playing', () => finish(true))

    document.body.appendChild(video)
    hls.loadSource(url)
    hls.attachMedia(video)
    video.play().catch(() => undefined)
  })
}
