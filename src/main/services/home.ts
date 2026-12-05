import type { HomeSection, Site, Vod } from '@shared/types'
import { asArray, buildCmsBrowseUrl, buildCmsUrl, isCmsOk } from './cms'
import { fetchText, parseLooseJson } from './http'
import { cmsItemToVod } from './search'
import { getSettings } from './settings'
import { getSites, resolveHeader } from './sites'
import { getParsed, listSources } from './sources'
import { readStore, writeStore } from './store'

/** 每个内容位最多放多少条。首页是横向滑动的，太多没必要，也省流量 */
const LIMIT = 48
/** 首页内容位缓存多久。首页是每次启动都看的第一个页面，不缓存等于每次启动都打一遍所有源 */
const TTL = 30 * 60 * 1000
/**
 * 失败的那几条只缓存 1 分钟。
 *
 * 「fetch failed」很多时候是一次网络的抖动（实测素博第一次拉就失败、紧接着重试就好了），
 * 按 10 分钟缓存下来会让用户盯着一条错误的横条看很久。
 */
const ERROR_TTL = 60 * 1000

interface Plan {
  key: string
  title: string
  origin: 'config' | 'default'
  site: Site
  typeId?: string
}

/**
 * 从配置源的 `home.sections` 里读内容位。
 *
 * `site` 这一项各家配置写得不一样：有的写站点 key，有的写中文名。
 * 所以按「key 精确 → 名字精确 → 名字互相包含」三级去找，都找不到就跳过。
 */
function matchSite(sites: Site[], ref: string): Site | undefined {
  const want = ref.trim()
  if (!want) return undefined
  const lower = want.toLowerCase()
  return (
    sites.find((s) => s.key === want) ??
    sites.find((s) => s.name === want) ??
    sites.find((s) => s.key.toLowerCase() === lower || s.name.toLowerCase() === lower) ??
    sites.find((s) => s.name.includes(want) || want.includes(s.name))
  )
}

/** 只对苹果CMS 类型的站点拉内容：网页规则站的「最近更新」得靠 HTML 规则，暂时不做 */
function isCms(site: Site): boolean {
  return (site.type === 3 || site.type === 4) && site.enabled && !site.unsupported && !!site.api
}

async function buildPlan(): Promise<{ plans: Plan[]; missing: HomeSection[] }> {
  const sites = (await getSites()).filter((s) => s.enabled)
  const sources = await listSources()
  const plans: Plan[] = []
  const missing: HomeSection[] = []
  const seen = new Set<string>()

  for (const source of sources) {
    if (!source.enabled) continue
    const sections = getParsed(source.id)?.home?.sections ?? []
    for (const raw of sections) {
      const title = String(raw?.title ?? '').trim()
      const ref = String(raw?.site ?? '').trim()
      if (!title && !ref) continue
      const site = matchSite(sites, ref)
      if (!site) {
        missing.push({
          key: `missing:${source.id}:${ref}`,
          title: title || ref,
          origin: 'config',
          items: [],
          error: `配置里写的影视源「${ref}」不在当前已启用的源里`
        })
        continue
      }
      if (!isCms(site)) {
        missing.push({
          key: `unsupported:${source.id}:${site.key}`,
          title: title || site.name,
          origin: 'config',
          siteKey: site.key,
          siteName: site.name,
          items: [],
          error: `${site.name} 不是苹果CMS 类型，首页内容位暂时只支持这类源`
        })
        continue
      }
      const typeId = raw?.typeId === undefined || raw?.typeId === '' ? undefined : String(raw.typeId)
      const key = `${site.key}::${typeId ?? 'latest'}`
      if (seen.has(key)) continue
      seen.add(key)
      plans.push({
        key,
        title: title || (typeId ? `${site.name} · ${typeId}` : `${site.name} · 最近更新`),
        origin: 'config',
        site,
        typeId
      })
    }
  }

  // 一条内容位都没配时给默认值：每个可用源一条「最近更新」。
  // 这样第一次用的用户打开首页就有东西看，而不是一片空白。
  if (!plans.length) {
    for (const site of sites) {
      if (!isCms(site)) continue
      plans.push({
        key: `${site.key}::latest`,
        title: `${site.name} · 最近更新`,
        origin: 'default',
        site
      })
    }
  }

  return { plans, missing }
}

async function loadSection(plan: Plan): Promise<HomeSection> {
  const base = {
    key: plan.key,
    title: plan.title,
    origin: plan.origin,
    siteKey: plan.site.key,
    siteName: plan.site.name
  }
  const urlOf = (pg: number): string =>
    plan.typeId
      ? buildCmsBrowseUrl(plan.site, 'detail', [plan.typeId], pg)
      : buildCmsUrl(plan.site, { ac: 'detail', pg })

  /** 拉某一页，失败就返回空数组（首页不该因为第二页挂了整条消失） */
  const page = async (pg: number): Promise<Vod[]> => {
    const url = urlOf(pg)
    const text = await fetchText(url, { header: await resolveHeader(plan.site, url) })
    const payload = parseLooseJson(text)
    if (!isCmsOk(payload)) return []
    return asArray<Record<string, unknown>>((payload as Record<string, unknown>)?.list).map((item) =>
      cmsItemToVod(item, plan.site)
    )
  }

  try {
    // ac=detail 会连 vod_play_url 一起带回来，点进详情就不用再请求一次。
    // 一次多拉两页：界面按屏幕宽度只显示一排，还要能「换一批」，素材得够换。
    const pages = await Promise.all([page(1), page(2)])
    const seen = new Set<string>()
    const items: Vod[] = []
    for (const list of pages) {
      for (const vod of list) {
        if (seen.has(vod.vod_id)) continue
        seen.add(vod.vod_id)
        items.push(vod)
        if (items.length >= LIMIT) break
      }
    }
    if (!items.length) return { ...base, items: [], error: '这一个内容位没有返回数据' }
    return { ...base, items }
  } catch (err) {
    return { ...base, items: [], error: (err as Error).message }
  }
}

interface HomeCacheFile {
  sig: string
  at: number
  sections: HomeSection[]
}

let cache: HomeCacheFile | null = null
/** 磁盘缓存只读一次 */
let hydrated = false
/** 后台刷新正在进行（避免重复打源） */
let refreshing = false

async function hydrateCache(): Promise<void> {
  if (hydrated) return
  hydrated = true
  const saved = await readStore<HomeCacheFile | null>('home-cache', null)
  if (saved?.sections?.length) cache = saved
}

function persistCache(): void {
  if (cache) writeStore('home-cache', cache)
}

/** 内容位变了就通知界面，不用用户手动刷新 */
let onUpdate: ((sections: HomeSection[]) => void) | null = null
export function setHomeUpdateListener(cb: (sections: HomeSection[]) => void): void {
  onUpdate = cb
}

/**
 * 首页内容位。配置里有 `home.sections` 就按配置来，没有就每个可用源给一条「最近更新」。
 *
 * 拉取是**失败不抛**的：某个源挂了只让那一条内容位自己显示错误，
 * 不能让整个首页白屏。
 */
export async function listHomeSections(force = false): Promise<HomeSection[]> {
  await hydrateCache()
  const { plans, missing } = await buildPlan()
  const sig = plans.map((p) => p.key).join('|')

  // 站点/配置还没就绪（刚启动那一瞬）时，别把空结果当成「今天没有更新」
  if (!plans.length) return cache ? [...cache.sections] : []

  const fresh = (): boolean => {
    if (!cache || cache.sig !== sig) return false
    const age = Date.now() - cache.at
    const limit = cache.sections.some((s) => s.error) ? ERROR_TTL : TTL
    return age < limit
  }

  // 命中且没过期：直接给现成的
  if (!force && fresh()) return [...cache!.sections, ...missing]

  // 过期但手上有旧数据：先把旧的铺出去（首页秒开），后台悄悄刷新，
  // 刷完通过 homeUpdated 事件把新内容推给界面，用户不用手动点刷新。
  if (!force && cache && cache.sig === sig) {
    const stale = [...cache.sections, ...missing]
    void refresh(plans, sig, missing)
    return stale
  }

  return refresh(plans, sig, missing)
}

/** 真正回源拉一遍所有内容位；完成后写缓存并通知界面 */
async function refresh(plans: Plan[], sig: string, missing: HomeSection[]): Promise<HomeSection[]> {
  if (refreshing) return [...(cache?.sections ?? []), ...missing]
  refreshing = true
  try {
    const settings = await getSettings()
    const concurrency = Math.max(1, Math.min(32, settings.concurrency ?? 8))
    const sections: HomeSection[] = new Array(plans.length)
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = cursor++
        if (index >= plans.length) return
        sections[index] = await loadSection(plans[index])
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, plans.length) }, () => worker()))

    const filled = sections.filter(Boolean)
    // 一行都没拿到（多半是网络全挂或配置还没就绪）就别覆盖缓存，
    // 否则首页会被一次失败刷成空白，还得手动点刷新
    if (!filled.length && cache?.sections.length) return [...cache.sections, ...missing]
    cache = { sig, at: Date.now(), sections: filled }
    persistCache()
    onUpdate?.([...filled, ...missing])
    return [...filled, ...missing]
  } finally {
    refreshing = false
  }
}

/** 站点列表变了（换源、启用开关）就得让缓存失效 */
export function clearHomeCache(): void {
  cache = null
  writeStore('home-cache', { sig: '', at: 0, sections: [] } satisfies HomeCacheFile)
}
