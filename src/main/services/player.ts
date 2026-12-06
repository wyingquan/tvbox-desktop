import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { PlayerInfo } from '@shared/types'
import { DEFAULT_UA } from './http'
import { getSettings } from './settings'
import { headersFor } from './streamResolve'

/**
 * 外部播放器接入。
 * 桌面端不内置解码器，遇到浏览器播不了的格式（mkv/ts/HEVC）时，
 * 把地址交给本机已安装的播放器是最省事也最稳的做法。
 */

interface Candidate {
  name: string
  paths: string[]
}

function programFiles(): string[] {
  const out: string[] = []
  for (const key of ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'LOCALAPPDATA']) {
    const dir = process.env[key]
    if (dir) out.push(dir)
  }
  const local = process.env['LOCALAPPDATA']
  if (local) out.push(join(local, 'Programs'))
  return out
}

/** PATH 里能直接找到的（绿色版 mpv / VLC 常常是这么装的） */
function pathDirs(): string[] {
  return (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)
}

/** macOS 的应用安装目录，第三方播放器基本都在这两处 */
function macAppRoots(): string[] {
  return ['/Applications', join(homedir(), 'Applications')]
}

/** macOS 上从 .app 里找到真正接受 URL 参数的可执行文件 */
function macCandidates(): Candidate[] {
  const roots = macAppRoots()
  const inside = (app: string, rel: string[]): string[] =>
    roots.map((root) => join(root, `${app}.app`, 'Contents', 'MacOS', ...rel))

  return [
    { name: 'IINA', paths: inside('IINA', ['iina-cli']) },
    { name: 'VLC', paths: inside('VLC', ['VLC']) },
    { name: 'mpv', paths: inside('mpv', ['mpv']) },
    { name: 'Infuse', paths: inside('Infuse', ['Infuse']) },
    { name: 'Elmedia Player', paths: inside('Elmedia Player', ['Elmedia Player']) }
  ]
}

function candidates(): Candidate[] {
  if (process.platform === 'darwin') return macCandidates()
  const roots = programFiles()
  const under = (...parts: string[]): string[] =>
    roots.map((root) => join(root, ...parts))
  const onPath = (exe: string): string[] => pathDirs().map((dir) => join(dir, exe))

  return [
    {
      name: 'PotPlayer',
      paths: [
        ...under('DAUM', 'PotPlayer', 'PotPlayerMini64.exe'),
        ...under('DAUM', 'PotPlayer', 'PotPlayerMini.exe'),
        ...under('PotPlayer', 'PotPlayerMini64.exe'),
        ...under('PotPlayer', 'PotPlayerMini.exe'),
        ...onPath('PotPlayerMini64.exe')
      ]
    },
    {
      name: 'mpv',
      paths: [
        ...under('mpv', 'mpv.exe'),
        ...under('mpv-player', 'mpv.exe'),
        ...under('mpv.net', 'mpvnet.exe'),
        ...onPath('mpv.exe')
      ]
    },
    {
      name: 'VLC',
      paths: [...under('VideoLAN', 'VLC', 'vlc.exe'), ...onPath('vlc.exe')]
    },
    {
      name: 'MPC-HC',
      paths: [
        ...under('MPC-HC', 'mpc-hc64.exe'),
        ...under('MPC-HC64', 'mpc-hc64.exe'),
        ...under('K-Lite Codec Pack', 'MPC-HC64', 'mpc-hc64.exe'),
        ...onPath('mpc-hc64.exe')
      ]
    },
    {
      name: 'MPC-BE',
      paths: [...under('MPC-BE x64', 'mpc-be64.exe'), ...onPath('mpc-be64.exe')]
    },
    {
      name: 'KMPlayer',
      paths: [
        ...under('The KMPlayer', 'KMPlayer64.exe'),
        ...under('KMPlayer', 'KMPlayer.exe'),
        ...onPath('KMPlayer64.exe')
      ]
    },
    {
      name: 'SMPlayer',
      paths: [...under('SMPlayer', 'smplayer.exe'), ...onPath('smplayer.exe')]
    }
  ]
}

/** 默认偏好顺序。用户没在设置里写 prefer 时用它 */
export const DEFAULT_PREFER = [
  'PotPlayer',
  'mpv',
  'VLC',
  'MPC-HC',
  'MPC-BE',
  'KMPlayer',
  'SMPlayer'
]

/** macOS 的偏好顺序：本机常见的几个播放器 */
export const DEFAULT_PREFER_MAC = ['IINA', 'mpv', 'VLC', 'Infuse', 'Elmedia Player']

/* ------------------------------------------------------------------ *
 * 系统文件关联：绿色版 / 装在奇怪目录里的播放器扫不到，但用户多半把它
 * 设成了 .mkv / .mp4 的默认打开方式，问一下注册表就能知道。
 * ------------------------------------------------------------------ */

const ASSOC_EXTS = ['.mkv', '.mp4', '.ts', '.flv']

/** 这些 ProgId 就算被设成默认也不是「播放器」，别往列表里塞 */
const NOT_A_PLAYER =
  /^(mse?edge|chrome|chromium|firefox|brave|opera|quark|vivaldi|360|sogou|qqbrowser|notepad|code|explorer|photos|mspaint|acdsee|wmp11\.assocfile)/i

function regQuery(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'reg',
      args,
      { windowsHide: true, timeout: 4000, maxBuffer: 512 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout ?? ''))
    )
  })
}

/** 从 `reg query` 的输出里取第一个 REG_SZ / REG_EXPAND_SZ 的值 */
function regValue(out: string): string {
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/REG_(?:EXPAND_)?SZ\s+(.+)$/)
    if (m) return m[1].trim()
  }
  return ''
}

/** 命令行 `"C:\a\b.exe" "%1"` → `C:\a\b.exe`；解析不出来返回空串 */
function exeOf(command: string): string {
  const trimmed = command.trim()
  if (!trimmed) return ''
  const quoted = trimmed.match(/^"([^"]+)"/)
  const raw = quoted ? quoted[1] : trimmed.split(/\s+/)[0]
  return /\.exe$/i.test(raw) ? raw : ''
}

async function fromRegistry(): Promise<PlayerInfo[]> {
  const out: PlayerInfo[] = []
  const seen = new Set<string>()

  for (const ext of ASSOC_EXTS) {
    // 用户改过默认就用 UserChoice，没改过就退回 .ext 的默认值
    let progId = regValue(
      await regQuery([
        'query',
        `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}\\UserChoice`,
        '/v',
        'ProgId'
      ])
    )
    if (!progId) {
      progId =
        regValue(await regQuery(['query', `HKCU\\Software\\Classes\\${ext}`, '/ve'])) ||
        regValue(await regQuery(['query', `HKLM\\Software\\Classes\\${ext}`, '/ve']))
    }
    if (!progId || NOT_A_PLAYER.test(progId)) continue

    let command = await regQuery(['query', `HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`, '/ve'])
    if (!regValue(command)) {
      command = await regQuery(['query', `HKLM\\Software\\Classes\\${progId}\\shell\\open\\command`, '/ve'])
    }
    const exe = exeOf(regValue(command))
    if (!exe || seen.has(exe.toLowerCase()) || !existsSync(exe)) continue
    seen.add(exe.toLowerCase())

    // ProgId 形如 `PotPlayer64.mkv`，去掉扩展名后缀当显示名
    const name = progId.replace(/\.[a-z0-9]+$/i, '').slice(0, 40) || '系统默认'
    out.push({ name, path: exe, source: 'registry' })
  }
  return out
}

/** 扫描本机常见安装路径，按用户设置的偏好排序 */
export async function detectPlayers(): Promise<PlayerInfo[]> {
  const settings = await getSettings()
  const prefer = settings.externalPlayer.prefer?.length
    ? settings.externalPlayer.prefer
    : process.platform === 'darwin'
      ? DEFAULT_PREFER_MAC
      : DEFAULT_PREFER
  const found: PlayerInfo[] = []
  const seen = new Set<string>()

  for (const candidate of candidates()) {
    for (const path of candidate.paths) {
      if (seen.has(path) || !existsSync(path)) continue
      seen.add(path)
      found.push({ name: candidate.name, path, source: 'scan' })
      break
    }
  }

  const rank = (info: PlayerInfo): number => {
    const i = prefer.indexOf(info.name)
    return i < 0 ? prefer.length : i
  }
  found.sort((a, b) => rank(a) - rank(b))

  // 认识的播放器排前面，系统关联里翻出来的排后面
  // （注册表只在 Windows 上有，macOS 走 .app 扫描就够）
  if (process.platform === 'win32') {
    try {
      const extra = (await fromRegistry()).filter((info) => !seen.has(info.path))
      for (const info of extra) seen.add(info.path)
      found.push(...extra)
    } catch {
      /* 注册表查不动就算了，扫描的结果照样能用 */
    }
  }

  // 设置里手填的那条：扫不到也照样列出来，不然界面上会出现
  // 「一个都没找到」但上面明明配着一个能用的播放器这种别扭局面
  const manual = settings.externalPlayer.command?.trim()
  if (manual && existsSync(manual) && !seen.has(manual)) {
    found.unshift({ name: '设置里指定的', path: manual, source: 'manual' })
  }
  return found
}

/** 用户手动指定的播放器优先，其次按偏好列表在本机找一个 */
export async function resolvePlayer(): Promise<string | null> {
  const settings = await getSettings()
  const manual = settings.externalPlayer.command?.trim()
  if (manual) {
    if (existsSync(manual)) return manual
    throw new Error(`设置里指定的播放器不存在：${manual}`)
  }
  const found = await detectPlayers()
  return found[0]?.path ?? null
}

export interface ProbeResult {
  /** 真实请求能不能拿到内容 */
  ok: boolean
  status: number
  /** 拿到了内容但不是播放列表/视频流 */
  kind?: 'hls' | 'video' | 'page'
  /** 「这条线路肯定打不开」——地区/版权封锁这类硬拦截 */
  blocked?: boolean
  /** 给界面直接显示的一句话原因 */
  reason?: string
  /** 服务端看到的我们这边的出口 IP，排查地区限制时最关键 */
  clientIp?: string
}

/**
 * 播放前预检。
 *
 * 采集站的 CDN 普遍做地区封锁：出口 IP 不在允许范围时直接回 403
 * `The region has been denied.`（页面的 `<address>` 里还会带上它看到的客户端 IP）。
 * 这种地址丢给 IINA / VLC 只会弹「无法打开文件或流媒体」，用户以为是播放器坏了。
 * 所以先自己请求一小段，把「地区被拒」这类结论直接翻译成人话。
 */
export async function probePlayable(rawUrl: string): Promise<ProbeResult> {
  const url = (rawUrl ?? '').trim()
  if (!/^https?:/i.test(url)) return { ok: true, status: 0 }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12000)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': DEFAULT_UA,
        Range: 'bytes=0-2047',
        ...(headersFor(url) ?? {})
      }
    })
    const type = (res.headers.get('content-type') ?? '').toLowerCase()

    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer()).subarray(0, 2048)
      const head = buf.toString('latin1')
      if (/#EXTM3U/.test(head)) return { ok: true, status: res.status, kind: 'hls' }
      if (type.startsWith('video/') || type.includes('octet-stream') || type.includes('mp2t')) {
        return { ok: true, status: res.status, kind: 'video' }
      }
      return { ok: true, status: res.status, kind: 'page' }
    }

    let body = ''
    try {
      body = (await res.text()).slice(0, 800)
    } catch {
      body = ''
    }
    const ip = /Connection:\s*([\d.]+)\s*\(Client\)/i.exec(body)?.[1]
    const regionDenied = /region has been denied|地区|geo[- ]?block/i.test(body)

    if (regionDenied || res.status === 451 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        blocked: true,
        clientIp: ip,
        reason: regionDenied
          ? `这条线路按地区拒绝了我们当前的网络出口${ip ? `（出口 IP ${ip}）` : ''}，换播放器也一样，得换出口或换源`
          : `线路回 ${res.status}，多半是防盗链/地区限制，换播放器也一样`
      }
    }
    return { ok: false, status: res.status, reason: `线路回 ${res.status}，可能已经失效` }
  } catch (err) {
    const msg = (err as Error).name === 'AbortError' ? '请求超时' : (err as Error).message
    return { ok: false, status: 0, reason: `连不上（${msg}）` }
  } finally {
    clearTimeout(timer)
  }
}

export interface OpenPlayerResult {
  player: string
  args: string[]
}

/** 调用外部播放器打开一个地址 */
export async function openInPlayer(
  rawUrl: string,
  title = '',
  preferred?: string
): Promise<OpenPlayerResult> {
  const url = (rawUrl ?? '').trim()
  if (!/^(https?|rtmp|rtsp|file):/i.test(url)) {
    throw new Error('播放地址不是受支持的协议')
  }
  // 界面上点了具体某个播放器就用它；没指定才按设置里的偏好挑一个
  const picked = preferred?.trim()
  if (picked && !existsSync(picked)) throw new Error(`这个播放器已经找不到了：${picked}`)
  const command = picked || (await resolvePlayer())
  if (!command) {
    throw new Error('没有找到可用的外部播放器，请在「设置」里手动指定播放器路径')
  }

  const settings = await getSettings()
  const template = settings.externalPlayer.args?.length
    ? settings.externalPlayer.args
    : ['{url}']
  const args = template.map((arg) =>
    arg.replace(/\{url\}/gi, url).replace(/\{title\}/gi, title || '')
  )

  // iina-cli 在没有 --no-stdin 时会把 stdin 当成输入源，而我们 spawn 时
  // stdio 是 ignore（stdin 指向 /dev/null），IINA 就会弹「无法打开文件或流媒体」。
  // 所以只要没显式给过，就补上这个开关。
  const finalArgs =
    /iina-cli($|\.exe)/i.test(command) && !args.includes('--no-stdin')
      ? ['--no-stdin', ...args]
      : args

  const child = spawn(command, finalArgs, { detached: true, stdio: 'ignore' })
  child.unref()
  return { player: command, args: finalArgs }
}
