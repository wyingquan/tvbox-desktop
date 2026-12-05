import type { ActorAgeGroup, ActorProfile, ActorTopic, ActorWork, Vod } from '@shared/types'
import { getActorPhotos, hasPhotos } from './actorPhotos'
import { describePeople } from './ai'
import { browseCategory } from './category'
import { listHomeSections } from './home'
import { readStore, writeStore } from './store'

/**
 * 演员专题。
 *
 * 数据来源分两层：
 * 1. 演员和作品全部来自本站自己抓到的片单——首页各站最近更新的条目里带 vod_actor，
 *    分类浏览（电影 / 电视剧前几页）里也带，所以「谁演了什么」是准的，点开还能直接找播放源。
 * 2. 出生日期和简介网上没有能稳定抓的接口（豆瓣影人页、维基都取不到），
 *    改让 DeepSeek 按姓名生成，只作展示用，界面上明确标注「AI 生成」。
 *
 * 资料是「先出人、后补简介」：先用缓存里的资料把专题铺出来，缺的人名再分批问 AI，
 * 每补完一批就把新的专题推给界面，不必让人干等几分钟。
 *
 * 结果缓存 12 小时；每个演员的 AI 资料另外缓存 30 天，避免反复请求。
 */

const CACHE = 'actors-cache'
const BIO_CACHE = 'actor-bio-cache'
const TTL = 12 * 60 * 60 * 1000
/** 最多展示多少位演员：按作品数排前面这些，再多页面就成电话簿了 */
const MAX_ACTORS = 120
/** 一次问 AI 多少个人名：整批塞进去会超出输出上限，JSON 就会截断 */
const BIO_BATCH = 12

interface BioEntry {
  birth?: string
  country?: string
  bio?: string
}

/** 国家 / 地区的固定顺序与展示名 */
const COUNTRIES: Array<{ key: string; label: string }> = [
  { key: '中国大陆', label: '中国大陆' },
  { key: '中国香港', label: '中国香港' },
  { key: '中国台湾', label: '中国台湾' },
  { key: '日本', label: '日本' },
  { key: '韩国', label: '韩国' },
  { key: '美国', label: '美国' },
  { key: '英国', label: '英国' },
  { key: '法国', label: '法国' },
  { key: '泰国', label: '泰国' },
  { key: '其他', label: '其他国家' }
]

/** AI 有时写「中国」「内地」「香港」「台湾」，统一到固定的几个名字上 */
function normalizeCountry(raw?: string): string | undefined {
  const v = (raw ?? '').trim()
  if (!v) return undefined
  if (/中国香港|香港|HK/i.test(v)) return '中国香港'
  if (/中国台湾|台湾|臺湾|TW/i.test(v)) return '中国台湾'
  if (/中国|大陆|内地|China/i.test(v)) return '中国大陆'
  if (/日本|Japan/i.test(v)) return '日本'
  if (/韩国|韓國|Korea/i.test(v)) return '韩国'
  if (/美国|美國|USA|United States/i.test(v)) return '美国'
  if (/英国|英國|UK|Britain/i.test(v)) return '英国'
  if (/法国|法國|France/i.test(v)) return '法国'
  if (/泰国|泰國|Thailand/i.test(v)) return '泰国'
  return '其他'
}

let memory: { at: number; topic: ActorTopic } | null = null
let bioMemory: { at: number; map: Record<string, BioEntry> } | null = null
let loaded = false
let building: Promise<ActorTopic> | null = null
/** 本次构建选中的演员和作品，补完资料时据此重算专题 */
let lastPicked: Array<[string, ActorWork[]]> = []
let filling = false
let photoFilling = false
let photoMemory: Record<string, { at: number; photos: string[] }> = {}
let onUpdate: ((topic: ActorTopic) => void) | null = null

export function onActorDataUpdate(cb: (topic: ActorTopic) => void): void {
  onUpdate = cb
}

async function hydrate(): Promise<void> {
  if (loaded) return
  loaded = true
  const saved = await readStore<{ at?: number; topic?: ActorTopic }>(CACHE, {})
  if (saved.topic) memory = { at: saved.at ?? 0, topic: saved.topic }
  const bios = await readStore<{ at?: number; map?: Record<string, BioEntry> }>(BIO_CACHE, {})
  if (bios.map) bioMemory = { at: bios.at ?? 0, map: bios.map }
  const photos = await readStore<{ map?: Record<string, { at: number; photos: string[] }> }>(
    'actor-photo-cache',
    {}
  )
  photoMemory = photos.map ?? {}
}

/** 演员字段一般是「张三,李四,王五」，也有写「张三(饰 xxx)」的，统一清一下 */
function splitActors(raw?: string): string[] {
  if (!raw) return []
  return raw
    .split(/[,，/、;；|]+/)
    .map((name) =>
      name
        .replace(/[（(].*?[）)]/g, '')
        .replace(/饰.*$/, '')
        .replace(/\s+/g, '')
        .trim()
    )
    .filter((name) => name.length >= 2 && name.length <= 12 && !/^(暂无|未知|无)$/.test(name))
}

const AGE_GROUPS: Array<{ key: string; label: string; min: number; max: number }> = [
  { key: 'u20', label: '20 岁以下', min: 0, max: 19 },
  { key: '20', label: '20–29 岁', min: 20, max: 29 },
  { key: '30', label: '30–39 岁', min: 30, max: 39 },
  { key: '40', label: '40–49 岁', min: 40, max: 49 },
  { key: '50', label: '50–59 岁', min: 50, max: 59 },
  { key: '60', label: '60 岁以上', min: 60, max: 200 }
]

function ageOf(birth?: string): number | undefined {
  const year = Number((birth ?? '').slice(0, 4))
  if (!Number.isFinite(year) || year < 1900) return undefined
  const age = new Date().getFullYear() - year
  return age >= 0 && age < 120 ? age : undefined
}

function groupOf(age?: number): string {
  if (age === undefined) return 'unknown'
  const hit = AGE_GROUPS.find((g) => age >= g.min && age <= g.max)
  return hit?.key ?? 'unknown'
}

/** 按「作品数」排，同一数量按名字排，保证每次结果稳定 */
function rank(table: Map<string, ActorWork[]>): Array<[string, ActorWork[]]> {
  return [...table.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .slice(0, MAX_ACTORS)
}

function compose(picked: Array<[string, ActorWork[]]>, vodCount: number): ActorTopic {
  const bios = bioMemory?.map ?? {}
  const photoMap = photoMemory
  const profiles: ActorProfile[] = picked.map(([name, works]) => {
    const entry = bios[name]
    const age = ageOf(entry?.birth)
    return {
      name,
      country: normalizeCountry(entry?.country),
      birth: entry?.birth,
      age,
      bio: entry?.bio,
      photos: photoMap[name]?.photos,
      works
    }
  })

  // 主分组：按国家 / 地区
  const groups: ActorAgeGroup[] = []
  for (const c of COUNTRIES) {
    const actors = profiles.filter((p) => p.country === c.key)
    if (actors.length) groups.push({ key: c.key, label: c.label, actors })
  }
  const noCountry = profiles.filter((p) => !p.country)
  if (noCountry.length) groups.push({ key: 'unknown', label: '国家未知', actors: noCountry })

  // 次分组：按年龄，界面上可以切换
  const ageGroups: ActorAgeGroup[] = []
  for (const g of AGE_GROUPS) {
    const actors = profiles.filter((p) => groupOf(p.age) === g.key)
    if (actors.length) ageGroups.push({ key: g.key, label: g.label, actors })
  }
  const noAge = profiles.filter((p) => groupOf(p.age) === 'unknown')
  if (noAge.length) ageGroups.push({ key: 'unknown', label: '年龄未知', actors: noAge })

  return {
    updatedAt: Date.now(),
    vodCount,
    total: profiles.length,
    groups,
    ageGroups
  }
}

/** 缺资料的人名分批问 AI；每补完一批就重算专题并推给界面 */
async function fillBios(picked: Array<[string, ActorWork[]]>, vodCount: number): Promise<void> {
  if (filling) return
  const map = { ...(bioMemory?.map ?? {}) }
  // 简介和国籍都要，缺哪个就补哪个（早先缓存里只有 birth / bio，没有国籍）
  const missing = picked
    .map(([name]) => name)
    .filter((name) => !map[name]?.bio || !map[name]?.country)
  if (!missing.length) return
  filling = true
  try {
    for (let i = 0; i < missing.length; i += BIO_BATCH) {
      const chunk = missing.slice(i, i + BIO_BATCH)
      try {
        const fresh = await describePeople(chunk)
        let added = 0
        for (const [name, entry] of Object.entries(fresh)) {
          if (!entry) continue
          const old = map[name]
          map[name] = {
            birth: entry.birth ?? old?.birth,
            country: entry.country ?? old?.country,
            bio: entry.bio ?? old?.bio
          }
          added += 1
        }
        if (added) {
          bioMemory = { at: Date.now(), map }
          writeStore(BIO_CACHE, bioMemory)
          const topic = compose(picked, vodCount)
          memory = { at: memory?.at ?? Date.now(), topic }
          writeStore(CACHE, memory)
          onUpdate?.(topic)
        }
      } catch {
        // 这一批 AI 失败不影响其他人，继续下一批
      }
    }
  } finally {
    filling = false
  }
}

/** 写真 / 剧照慢慢补：每补完一位就推一版，卡片上的图会陆续出现 */
async function fillPhotos(picked: Array<[string, ActorWork[]]>, vodCount: number): Promise<void> {
  if (photoFilling) return
  const missing = picked.map(([name]) => name).filter((name) => !hasPhotos(name))
  if (!missing.length) return
  photoFilling = true
  try {
    // 并发 3 个，避免被图片站限流
    const queue = [...missing]
    const workers = Array.from({ length: 3 }, async () => {
      for (;;) {
        const name = queue.shift()
        if (!name) return
        try {
          const photos = await getActorPhotos(name)
          if (!photos.length) continue
          photoMemory = { ...photoMemory, [name]: { at: Date.now(), photos } }
          const topic = compose(picked, vodCount)
          memory = { at: memory?.at ?? Date.now(), topic }
          writeStore(CACHE, memory)
          onUpdate?.(topic)
        } catch {
          // 单人失败不影响其他人
        }
      }
    })
    await Promise.all(workers)
  } finally {
    photoFilling = false
  }
}

async function build(): Promise<ActorTopic> {
  const sections = await listHomeSections()
  const vods: Vod[] = []
  const seenVod = new Set<string>()

  const push = (vod: Vod): void => {
    const key = `${vod.siteKey}|${vod.vod_id}`
    if (seenVod.has(key)) return
    seenVod.add(key)
    vods.push(vod)
  }

  for (const section of sections) for (const vod of section.items) push(vod)

  // 首页只有各站最近更新的八十来条，人和作品都太少；
  // 再按「电视剧」「电影」各取前两页，把在播的剧集也纳进来。
  const extra: Array<[string, number]> = [
    ['电视剧', 1],
    ['电视剧', 2],
    ['电影', 1],
    ['电影', 2]
  ]
  for (const [bucket, page] of extra) {
    try {
      const res = await browseCategory(bucket, '', page)
      for (const site of res.results) for (const vod of site.list) push(vod)
    } catch {
      // 某个大类没取到就算了，首页那批仍然能用
    }
  }

  // 演员 → 作品
  const table = new Map<string, ActorWork[]>()
  for (const vod of vods) {
    const actors = splitActors(vod.vod_actor)
    if (!actors.length) continue
    const work: ActorWork = {
      title: vod.vod_name,
      pic: vod.vod_pic,
      year: vod.vod_year,
      typeName: vod.type_name,
      remarks: vod.vod_remarks,
      siteKey: vod.siteKey,
      siteName: vod.siteName,
      vodId: vod.vod_id
    }
    for (const name of new Set(actors)) {
      const list = table.get(name) ?? []
      if (!list.some((w) => w.title === work.title)) list.push(work)
      table.set(name, list)
    }
  }

  const picked = rank(table)
  lastPicked = picked
  const topic = compose(picked, vods.length)
  memory = { at: Date.now(), topic }
  writeStore(CACHE, memory)
  // 简介慢慢补：先把人铺出来，AI 补完一批就推一版新的
  void fillBios(picked, vods.length)
  void fillPhotos(picked, vods.length)
  return topic
}

export async function getActorTopic(force = false): Promise<ActorTopic> {
  await hydrate()
  if (!force && memory && Date.now() - memory.at < TTL) {
    // 过期的也先给：界面立刻有位有人，后台再刷一版
    if (Date.now() - memory.at > TTL) void build().catch(() => undefined)
    else if (lastPicked.length) void fillPhotos(lastPicked, memory.topic.vodCount)
    return memory.topic
  }
  if (building) return building
  building = build().finally(() => {
    building = null
  })
  return building
}

export function clearActorCache(): void {
  memory = null
  bioMemory = null
  photoMemory = {}
  lastPicked = []
  writeStore(CACHE, {})
  writeStore(BIO_CACHE, {})
}

/** 点「刷新」时顺手把缺的简介再补一轮 */
export function resumeActorBios(): void {
  if (!lastPicked.length) return
  void fillBios(lastPicked, memory?.topic.vodCount ?? 0)
  void fillPhotos(lastPicked, memory?.topic.vodCount ?? 0)
}
