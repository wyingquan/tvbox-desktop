/**
 * 底部状态栏「正在干什么」的文案管理。
 *
 * base 是当前页面（由路由决定），task 是页面上正在跑的具体动作（抓海报、聚合搜索…）。
 * 有 task 就显示 task，任务结束自动回落到 base —— 这样长任务能显示到「第几步」。
 */

let base = '正在浏览'
let task = ''
/** 任务优先级：数值大的不会被数值小的覆盖（手动「抓取全部海报」压过页面自动补图） */
let level = 0
let last = ''

function push(): void {
  const text = task || base
  if (!text || text === last) return
  last = text
  window.dispatchEvent(new CustomEvent('tvbox-activity', { detail: text }))
  void window.api.status.activity(text).catch(() => undefined)
}

export function setBaseActivity(text: string): void {
  base = text
  push()
}

export function beginTask(text: string, priority = 1): void {
  task = text
  level = priority
  push()
}

export function updateTask(text: string, priority = 1): void {
  if (!task) {
    beginTask(text, priority)
    return
  }
  if (priority < level) return
  task = text
  level = priority
  push()
}

export function endTask(priority = 1): void {
  if (!task || priority < level) return
  task = ''
  push()
}
