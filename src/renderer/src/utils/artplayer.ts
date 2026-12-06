import Artplayer from 'artplayer'
import Hls from 'hls.js'
import { isHls } from '@/utils/media'
import { makeStreamLoader, type AdStripResult } from '@/utils/adFilter'
import { FragmentPrefetcher } from '@/utils/prefetch'

/**
 * Artplayer 的构造被播放页（点播）和直播页共用，所以抽到这里。
 * 最容易踩的坑写在下面 createArt 里。
 */

/** 给 hls.js 的分片请求带上 Referer：不少 CDN 会校验来源 */
function makeM3u8Loader(
  referer: string | undefined,
  live: boolean,
  skipAds?: boolean,
  onAdsStripped?: (result: AdStripResult) => void,
  prefetch?: boolean
) {
  return function playM3u8(video: HTMLVideoElement, url: string, art: Artplayer): void {
    const host = art as Artplayer & { hls?: Hls }
    if (host.hls) {
      host.hls.destroy()
      host.hls = undefined
    }
    if (Hls.isSupported()) {
      // 点播才预取：直播的清单一直在往前滚，预取窗口没有意义还会抢带宽
      const prefetcher =
        prefetch && !live
          ? new FragmentPrefetcher({ concurrency: 5, ahead: 12, referer })
          : undefined

      const hls = new Hls({
        // 公开采集站的 CDN 实测在 20KB/s～200KB/s 之间剧烈抖动，还会整片超时。
        // 缓冲给浅了（原来是 30s）就会「放两秒转三秒」，所以点播把水位拉高，
        // 靠长时间预缓冲把抖动吃掉；直播不能攒这么久，否则延迟和直播源脱节。
        maxBufferLength: live ? 30 : 120,
        maxMaxBufferLength: live ? 120 : 600,
        maxBufferSize: (live ? 20 : 40) * 1000 * 1000,
        // 回看缓冲留 30s，回拖不用重新拉
        backBufferLength: 30,
        // 低延迟模式会把 buffer 目标压到一两片，正好和上面的思路相反
        lowLatencyMode: false,
        // 慢源上单片的超时要比默认 20s 更宽，否则正常但很慢的分片会被判失败
        fragLoadingTimeOut: 30_000,
        fragLoadingMaxRetry: 8,
        fragLoadingRetryDelay: 1500,
        levelLoadingTimeOut: live ? 30_000 : 20_000,
        levelLoadingMaxRetry: 6,
        // 实测部分国内直播 CDN（如 sxmty 系）首个清单要 10s+，冷启动更久，
        // 15s 会把「其实能播」的源直接判死，所以直播给到 30s 并多留重试。
        manifestLoadingTimeOut: live ? 30_000 : 20_000,
        manifestLoadingMaxRetry: live ? 8 : 4,
        manifestLoadingRetryDelay: 800,
        manifestLoadingMaxRetryTimeout: 20_000,
        // 直播追帧：落后太多时加速追上，别一直落后一个 GOP
        liveSyncDurationCount: 3,
        maxLiveSyncPlaybackRate: 2,
        liveDurationInfinity: true,
        // 起播的带宽估计：点播宁可估低一点，先稳住再往上爬；
        // 直播多档差距能到 3 倍（691k–2231k），估低了会糊着放好几秒，所以给足。
        abrEwmaDefaultEstimate: live ? 4_000_000 : 700_000,
        // 升档保守、降档果断：源慢时最怕 ABR 反复横跳
        abrBandWidthFactor: live ? 0.95 : 0.85,
        abrBandWidthUpFactor: live ? 0.7 : 0.6,
        // 清单里插的博彩广告在加载层直接摘掉，播放器根本看不到那几段
        // 清单过滤 + 分片预取都放在这一层加载器里
        ...(skipAds || prefetcher
          ? {
              loader: makeStreamLoader({
                referer,
                skipAds: Boolean(skipAds) && !live,
                prefetcher,
                onStripped: (result) => onAdsStripped?.(result)
              })
            }
          : {}),
        xhrSetup: referer
          ? (xhr): void => {
              try {
                xhr.setRequestHeader('Referer', referer)
              } catch {
                /* 某些环境不允许设置，忽略 */
              }
            }
          : undefined
      })
      hls.loadSource(url)
      hls.attachMedia(video)
      host.hls = hls

      /** 按「当前带宽估计能扛住的档位」起播，而不是无脑上最高档 */
      const pickStartLevel = (): number => {
        const levels = hls.levels ?? []
        if (levels.length < 2) return levels.length ? 0 : -1
        const est = hls.bandwidthEstimate || (live ? 4_000_000 : 700_000)
        const budget = est * (live ? 0.9 : 0.8)
        let best = 0
        for (let i = 0; i < levels.length; i++) {
          const rate = levels[i].bitrate ?? 0
          // levels 按码率升序排，碰到第一档扛不住的就可以停
          if (rate <= budget) best = i
          else break
        }
        return best
      }

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        const level = pickStartLevel()
        // 用 nextLevel 而不是 currentLevel：currentLevel 会把 ABR 钉死在这一档，
        // nextLevel 只影响下一片，网速跟不上时 ABR 还能自己降回来。
        if (level > 0) hls.nextLevel = level
      })

      /**
       * 带宽吃紧时主动降一档。
       *
       * 只靠 hls.js 自带的 ABR 在这个量级的抖动下反应太慢：它会先连续拉到超时，
       * 播放器已经卡住了才降档。这里在「连续两片拉得慢」和「卡住超过 6 秒」两个
       * 时机各降一档，让画面先动起来，比等 ABR 收敛快得多。
       */
      let slowFrags = 0
      let lastDowngrade = 0
      const downgrade = (reason: string): void => {
        const cur = hls.currentLevel
        const levels = hls.levels ?? []
        if (levels.length < 2 || cur <= 0) return
        if (Date.now() - lastDowngrade < 8000) return
        lastDowngrade = Date.now()
        slowFrags = 0
        hls.nextLevel = cur - 1
        art.notice.show = `${reason}，已自动降到 ${levels[cur - 1]?.height ? `${levels[cur - 1].height}P` : '更低画质'}`
      }

      hls.on(Hls.Events.FRAG_LOADED, (_e, data) => {
        const levels = hls.levels ?? []
        const cur = hls.currentLevel
        if (cur < 0 || cur >= levels.length) return
        const stats = data.frag.stats
        const ms = (stats.loading?.end ?? 0) - (stats.loading?.start ?? 0)
        if (ms <= 0) return
        const kbps = ((data.frag.duration || 6) === 0 ? 0 : (stats.total ?? 0) * 8) / ms
        const need = levels[cur].bitrate ?? 0
        // 分片下载耗时已经超过它承载的时长，说明这一档撑不住
        if (need > 0 && kbps < need * 0.9) {
          slowFrags++
          if (slowFrags >= 2) downgrade('网速跟不上')
        } else if (kbps > need * 1.6) {
          slowFrags = 0
        }
      })

      /**
       * 编码能力探测。
       *
       * 直播源里混着 MPEG-1 Layer II（mp2）和 AC-3 音轨，Chromium 没有这两个解码器，
       * 表现是**完全不报错**：readyState 停在 1、currentTime 不走、video.error 一直是 null，
       * 界面上就是黑屏转圈。外部播放器（VLC/IINA）自带解码器所以照放，这就是
       * 「外部能放、内置放不了」的来源。实测 152 内核：h264/hevc/aac 都是 true，
       * mp4a.6B（mp2）和 ac-3 是 false。
       *
       * 这里在 hls.js 解析出音轨编码时先查一遍能力，解不了就直接抛事件，不用干等。
       */
      hls.on(Hls.Events.BUFFER_CODECS, (_e, data) => {
        const audio = data.audio
        const codec = audio?.codec
        if (!codec) return
        let ok = true
        try {
          ok = MediaSource.isTypeSupported(`audio/mp4;codecs="${codec}"`)
        } catch {
          ok = true
        }
        if (ok) return
        video.dispatchEvent(
          new CustomEvent('tvbox-bad-codec', {
            detail: { codec, kind: 'audio' },
            bubbles: true
          })
        )
      })

      /**
       * 起播看门狗。
       *
       * 有些源既不解码报错也不给数据（拉流半死不活），播放器就那么干等着。
       * 10 秒内 readyState 没到 2（有当前帧可播）就认定这条线路起不来，
       * 交给页面去换线路 / 提示用外部播放器，而不是让人对着黑屏猜。
       */
      let gotData = video.readyState >= 2
      const onDataReady = (): void => {
        gotData = true
      }
      video.addEventListener('loadeddata', onDataReady)
      video.addEventListener('playing', onDataReady)
      // 海外直播源冷启动实测要 10–18 秒才出第一帧，超时给短了会把好频道误判成坏的
      // 直播冷启动（DNS+TLS+首片）实测可达 20–40s，太早弹「放不了」会误伤
      const waitMs = live ? 45_000 : 12_000
      const watchdog = setTimeout(() => {
        if (gotData) return
        video.dispatchEvent(
          new CustomEvent('tvbox-no-data', {
            detail: { waited: Math.round(waitMs / 1000) },
            bubbles: true
          })
        )
      }, waitMs)

      // 卡住不再动：等 6 秒还没恢复就降档并重新拉流
      let stallTimer: ReturnType<typeof setTimeout> | undefined
      const clearStall = (): void => {
        if (stallTimer) {
          clearTimeout(stallTimer)
          stallTimer = undefined
        }
      }
      const onWaiting = (): void => {
        clearStall()
        stallTimer = setTimeout(() => {
          downgrade('播放卡顿')
          hls.startLoad()
        }, 6000)
      }
      const onPlaying = (): void => clearStall()
      video.addEventListener('waiting', onWaiting)
      video.addEventListener('playing', onPlaying)
      video.addEventListener('timeupdate', onPlaying)

      let recovered = 0
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return
        // 网络抖动是这类源的常态，多救几次再报错
        if (recovered < 4) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            recovered++
            // 连续的网络错误说明这一档拉不动，降一档再续
            if (recovered >= 2) downgrade('线路不稳')
            hls.startLoad()
            return
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            recovered++
            hls.recoverMediaError()
            return
          }
        }
        art.notice.show = `播放出错：${data.details}`
      })
      art.on('destroy', () => {
        prefetcher?.stop()
        clearStall()
        clearTimeout(watchdog)
        video.removeEventListener('loadeddata', onDataReady)
        video.removeEventListener('playing', onDataReady)
        video.removeEventListener('waiting', onWaiting)
        video.removeEventListener('playing', onPlaying)
        video.removeEventListener('timeupdate', onPlaying)
        hls.destroy()
      })
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url
    } else {
      art.notice.show = '当前环境不支持 HLS 播放'
    }
  }
}

export interface ArtOptions {
  url: string
  referer?: string
  accent?: string
  poster?: string
  /** 直播源通常没有时长/倍速的意义 */
  live?: boolean
  /** 是否过滤清单里插播的广告段（博彩 / 引流短片） */
  skipAds?: boolean
  /** 过滤掉广告后回调一次，页面拿它做提示 */
  onAdsStripped?: (result: AdStripResult) => void
  /** 多连接并行预取分片：绕开 CDN 的单连接限速 */
  prefetch?: boolean
}

export function createArt(el: HTMLDivElement, opts: ArtOptions): Artplayer {
  const hls = isHls(opts.url)
  return new Artplayer({
    container: el,
    url: opts.url,
    // type / customType / poster 都只在有值时才传。
    // Artplayer 的 option 校验器（artplayer.mjs 的 scheme 表）要求这几项必须是字符串，
    // 显式传 undefined 会直接抛 `'option.type' require 'string' type, but got 'undefined'`
    // 或 `'option.poster' ...`，而 React 没有错误边界时会把整棵组件树卸载 —— 整页白屏。
    ...(opts.poster ? { poster: opts.poster } : {}),
    ...(hls
      ? {
          type: 'm3u8' as const,
          customType: {
            m3u8: makeM3u8Loader(
              opts.referer,
              Boolean(opts.live),
              opts.skipAds,
              opts.onAdsStripped,
              opts.prefetch
            )
          }
        }
      : {}),
    autoplay: true,
    volume: 0.8,
    pip: true,
    fullscreen: true,
    fullscreenWeb: true,
    setting: true,
    hotkey: true,
    playbackRate: !opts.live,
    aspectRatio: true,
    miniProgressBar: true,
    airplay: true,
    theme: opts.accent ?? '#2563EB',
    lang: 'zh-CN',
    moreVideoAttr: opts.referer ? { crossOrigin: 'anonymous' } : {}
  })
}
