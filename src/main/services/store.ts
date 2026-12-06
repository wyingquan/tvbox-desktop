import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * 持久化缓存：SQLite（用 Electron 自带的 node:sqlite，不需要编译原生模块）。
 *
 * 一个 key 就是以前的一个 json 文件（catalog-cache / douban-cache / nostalgia-poster-cache…），
 * value 仍然是 JSON 文本，所以上层服务一行都不用改：
 *   readStore(name) → 内存命中 → 查 kv 表 → 最后才回退读老 .json（一次性迁移）
 * 写：先改内存，200 ms 防抖后在一个事务里批量 upsert；退出前同步 flush，保证不丢。
 *
 * 相比原来「一功能一个 json」：省掉整文件重写（douban-cache 7 MB 每次都从头写太浪费），
 * 也不会因为写到一半崩了就留下半截文件。
 */

const DEBOUNCE_MS = 200
const DB_FILE = 'cache.db'

const memory = new Map<string, unknown>()
const dirty = new Set<string>()
let timer: NodeJS.Timeout | null = null
let db: DatabaseSync | null = null
let openFailed = false

function dbPath(): string {
  return join(app.getPath('userData'), DB_FILE)
}

function legacyPath(name: string): string {
  return join(app.getPath('userData'), `${name}.json`)
}

function open(): DatabaseSync | null {
  if (db) return db
  if (openFailed) return null
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    db = new DatabaseSync(dbPath())
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS kv (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL,
        updated INTEGER NOT NULL
      );
    `)
    return db
  } catch (err) {
    openFailed = true
    console.error('[store] 打不开 cache.db，退化成纯内存', err)
    return null
  }
}

/** 老版本留下的 xxx.json：第一次读不到时导入进来，之后就只认 SQLite */
function importLegacy(name: string): unknown | undefined {
  const file = legacyPath(name)
  if (!existsSync(file)) return undefined
  try {
    const data = JSON.parse(readFileSync(file, 'utf-8')) as unknown
    writeStore(name, data)
    return data
  } catch (err) {
    console.error(`[store] 迁移 ${name}.json 失败`, err)
    return undefined
  }
}

export async function readStore<T>(name: string, fallback: T): Promise<T> {
  if (memory.has(name)) return memory.get(name) as T

  const handle = open()
  if (handle) {
    try {
      const row = handle.prepare('SELECT v FROM kv WHERE k = ?').get(name) as
        | { v?: string }
        | undefined
      if (row?.v) {
        const data = JSON.parse(row.v) as T
        memory.set(name, data)
        return data
      }
    } catch (err) {
      console.error(`[store] 读取 ${name} 失败`, err)
    }
  }

  const legacy = importLegacy(name)
  if (legacy !== undefined) {
    memory.set(name, legacy)
    return legacy as T
  }

  memory.set(name, fallback)
  return fallback
}

function flushNow(): void {
  if (!dirty.size) return
  const handle = open()
  const names = [...dirty]
  dirty.clear()
  if (!handle) return
  try {
    handle.exec('BEGIN')
    const stmt = handle.prepare('INSERT OR REPLACE INTO kv (k, v, updated) VALUES (?, ?, ?)')
    const now = Date.now()
    for (const name of names) {
      stmt.run(name, JSON.stringify(memory.get(name) ?? null), now)
    }
    handle.exec('COMMIT')
  } catch (err) {
    try {
      handle.exec('ROLLBACK')
    } catch {
      /* 已经回滚过了 */
    }
    console.error('[store] 批量写入失败', err)
  }
}

export function writeStore<T>(name: string, data: T): void {
  memory.set(name, data)
  dirty.add(name)
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    flushNow()
  }, DEBOUNCE_MS)
}

/**
 * 立即落盘。同步写：before-quit 里来不及等 Promise，
 * 同步执行才能保证关窗口那一下不丢数据（签名保留 async，兼容旧调用点）。
 */
export async function flushStore(name?: string): Promise<void> {
  if (name) {
    if (!dirty.has(name)) return
    const handle = open()
    if (!handle) return
    try {
      handle
        .prepare('INSERT OR REPLACE INTO kv (k, v, updated) VALUES (?, ?, ?)')
        .run(name, JSON.stringify(memory.get(name) ?? null), Date.now())
      dirty.delete(name)
    } catch (err) {
      console.error(`[store] 写入 ${name} 失败`, err)
    }
    return
  }
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  flushNow()
}

/**
 * 启动时把数据目录里还剩下的所有 xxx.json 一次性搬进 kv 表。
 * 以前是「第一次访问某页才迁移」，用户不进那个页面就一直是两套数据；
 * 现在启动就搬完，之后只认 SQLite（老文件保留不删，出问题还能回滚）。
 */
export async function hydrateLegacy(): Promise<void> {
  const dir = app.getPath('userData')
  let files: string[] = []
  try {
    files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.json'))
  } catch (err) {
    console.error('[store] 扫描老缓存失败', err)
    return
  }
  const handle = open()
  let migrated = 0
  for (const file of files) {
    const name = file.slice(0, -'.json'.length)
    try {
      const hasRow = handle
        ? Boolean(handle.prepare('SELECT 1 FROM kv WHERE k = ?').get(name))
        : false
      if (hasRow) continue
      const data = JSON.parse(readFileSync(join(dir, file), 'utf-8')) as unknown
      writeStore(name, data)
      migrated += 1
    } catch (err) {
      console.error(`[store] 迁移 ${file} 失败`, err)
    }
  }
  await flushStore()
  if (migrated) console.log(`[store] 已把 ${migrated} 个 json 缓存迁进 cache.db`)
}

/** 同一个 cache.db 句柄，别的模块（比如图片缓存）需要建自己的表时用 */
export function kvDb(): DatabaseSync | null {
  return open()
}

/** 供调试 / 「打开数据目录」使用：数据现在都在这一个文件里 */
export function storePath(name?: string): string {
  void name
  return dbPath()
}