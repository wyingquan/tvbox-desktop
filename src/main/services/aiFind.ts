import type { AiFindHit, AiFindItem, AiFindResult } from '@shared/types'
import { askAi } from './ai'
import { searchableSites, searchSite } from './search'

/**
 * AI 找片：把用户那句模糊的描述（「小时候看过一个男主穿越成皇帝的剧」）
 * 交给 DeepSeek，让它先列出 6 部最可能对得上的真实影视，
 * 再拿这些片名去本站各片源里搜一遍，能搜到源的直接给播放入口。
 *
 * 模型只负责「想出片名」，能不能看不靠它；搜不到的也会照样列出来，
 * 但界面上会明确标「本站没源」。
 */

const SYSTEM = [
  '你是一个中文影视资料库助手。用户会用一句很模糊的话描述他想找的电影或电视剧（可能是剧情、人物、场景、台词片段、年代感）。',
  '请判断他找的是哪几部片子，按可能性从高到低给出 6 部。',
  '',
  '只输出 JSON 数组，不要任何解释、不要 Markdown 代码块，格式：',
  '[{"title":"片名（中文优先，用官方中文名）","year":"上映或首播年份，不确定就留空字符串","type":"电影 / 电视剧 / 动画 / 综艺 / 纪录片","reason":"一句话说明为什么可能是这部（对应他描述里的哪个点）"}]',
  '',
  '硬性要求：',
  '1. 必须是真实存在、有正式名称的片子，绝对不要编造片名，也不要用「类似某某的作品」这种模糊说法。',
  '2. 拿不准就不要硬凑满 6 部，可以只给 2 到 5 部。',
  '3. 每部片的 reason 控制在 30 字以内，简体中文。',
  '4. 如果描述里的信息实在无法对应到任何具体片子，就输出 []。'
].join('\n')

interface RawGuess {
  title?: string
  year?: string
  type?: string
  reason?: string
}

/** 模型偶尔会套 ```json 代码块，或者前后带解释，这里只把数组掏出来 */
function parseGuesses(text: string): RawGuess[] {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim()
  const start = cleaned.indexOf('[')
  const end = cleaned.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1)) as RawGuess[]
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

export async function aiFind(query: string): Promise<AiFindResult> {
  const text = (query ?? '').trim()
  if (!text) throw new Error('先写一句你想找的片子是什么样的')
  const started = Date.now()

  const answer = await askAi(SYSTEM, `用户要找的片子：${text}`, 900, 90_000)
  const guesses = parseGuesses(answer)
    .filter((g) => (g.title ?? '').trim().length > 0)
    .slice(0, 6)

  if (!guesses.length) {
    return {
      query: text,
      ms: Date.now() - started,
      items: [],
      note: '这句描述我没能对应到具体片子，补充一点细节（年代、国家、主演、某个情节）再试一次。'
    }
  }

  // 注意：不能并发调 searchAll —— 它内部用一个全局 token，新的调用会把上一个取消掉。
  // 这里自己按站点并发搜，每个片名 3 路同时跑，6 个片名分 2 批。
  const sites = await searchableSites()

  const searchOne = async (title: string): Promise<AiFindHit[]> => {
    const hits: AiFindHit[] = []
    const seen = new Set<string>()
    let index = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = index++
        if (i >= sites.length || hits.length >= 6) return
        const site = sites[i]
        try {
          const result = await searchSite(site, title, 3)
          for (const vod of result.list) {
            if (hits.length >= 6) break
            // 片名要基本对上，避免搜索把不相关的片子塞进来
            if (!vod.vod_name.includes(title) && !title.includes(vod.vod_name)) continue
            const key = `${site.key}|${vod.vod_id}`
            if (seen.has(key)) continue
            seen.add(key)
            hits.push({
              siteKey: site.key,
              siteName: site.name,
              vodId: vod.vod_id,
              vodName: vod.vod_name,
              vodPic: vod.vod_pic,
              remarks: vod.vod_remarks,
              year: vod.vod_year
            })
          }
        } catch {
          // 单个站点失败忽略
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, sites.length) }, () => worker()))
    return hits.slice(0, 4)
  }

  const items: AiFindItem[] = new Array(guesses.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++
      if (index >= guesses.length) return
      const guess = guesses[index]
      const title = (guess.title ?? '').trim()
      const hits = await searchOne(title)
      items[index] = {
        title,
        year: (guess.year ?? '').trim() || undefined,
        type: (guess.type ?? '').trim() || undefined,
        reason: (guess.reason ?? '').trim() || undefined,
        hits
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, guesses.length) }, () => worker()))

  // 有源的排前面，其次保持模型给的顺序
  items.sort((a, b) => Number(b.hits.length > 0) - Number(a.hits.length > 0))

  return {
    query: text,
    ms: Date.now() - started,
    items,
    note: items.some((i) => i.hits.length) ? undefined : '这些片本站片源里都没搜到，可以按片名去搜索页手动找找看。'
  }
}
