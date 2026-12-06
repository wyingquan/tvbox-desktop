# TVBox Desktop

[![License](https://img.shields.io/github/license/wyingquan/tvbox-desktop?color=16A34A)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-44-47848F)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB)](https://react.dev/)

纯白极简的桌面影视聚合客户端。吃安卓 TVBox 的配置订阅格式（苹果 CMS v10 采集接口），把「找片 → 看片」压缩成两次点击。

本仓库 fork 自 [@hgtuj5688/tvbox-desktop](https://github.com/hgtuj5688/tvbox-desktop) 的 Windows 版，日常在 macOS 上以**源码直跑 + 手工组装 `.app`** 的方式使用，因此在此基础上加了一批原版没有的栏目：当前热播、独播资源、纪录片、豆瓣电影、资源库、AI 找片、B站导航、美日韩剧、演员专题和黑名单。

![首页](shots/home.png)

---

## 现在有什么

| 栏目 | 数据来源 | 说明 |
|---|---|---|
| 首页 | 本机影视源 | 多个内容位并排，卡片可点进详情；已看过的片自动隐藏 |
| 当前热播 | 爱奇艺 / 腾讯视频 / 优酷 / 芒果 TV / 央视 / 搜狐 等站点热榜 | 只收电影与电视剧，标注平台与热度 |
| 独播资源 | 各平台独播标签 | 同一部片在多个平台出现时合并展示 |
| 纪录片 | 央视、各平台纪录片频道 + 本机片源 | 专题列表，可直接跳详情 |
| 豆瓣电影 | `movie.douban.com` | 沿用豆瓣自己的分类与标签；页码固定给 5 个，翻到空页会回退并提示 |
| 资源库 | 公开苹果 CMS 采集站整库 | 电影 / 剧集 / 动漫 / 综艺 / 短剧分叶子类目列全库（十几万条），可按类目 + 年份筛选、按时间翻页 |
| AI 找片 | DeepSeek + 本机片源 | 用一句模糊描述（剧情、人物、台词片段）让模型列候选片名，再逐条去 9 个站搜源，搜不到的标「本站没源」 |
| B站导航 | B站公开接口 | 电影 6800+ / 番剧 4200+ / 纪录片 3800+ / 国创 3100+ / 电视剧 1900+ / 综艺 600，整库分页 + 四种排序；另有全站热门、动画区、游戏区、知识区榜单 |
| 美日韩剧 | 本机 9 个采集站聚合 | 地区（欧美 / 日本 / 韩国 / 泰国 / 港台 / 海外）+ 年份（2026 → 2020 及以前）双筛选 |
| 成人空间 | 手工精编 + 豆瓣题材标签 | 精编 82 部人工整理（情欲 / 犯罪 / 心理 / 社会 / 邪典），另有按豆瓣标签自动聚合的扩展片单（实测 200+ 部）；只收院线片与正规发行影片 |（实测 579 部：情欲 189 / 社会 171 / 犯罪 91 / 心理 71 / 邪典 57）
| 演员专题 | 本机片源 + AI + 图片搜索 | 国家 / 地区与年龄两排条件可叠加；每位演员附 AI 简介、4 张写真 / 剧照、参演作品文字标签 |
| 分类浏览 | 本机影视源 | 电影 / 电视剧 / 动漫 / 综艺 / 纪录片… 大类 + 子分类 + 年份 |
| 电视直播 | m3u / txt 直播源 | 线路体检、按分组切换 |
| 收藏与历史 | 本地 | 收藏、观看历史（含外部播放器播放记录）、黑名单三个 tab |
| 搜索 | 全部启用站点 | 一次搜 9 个站，同名去重后按响应速度排序 |

### 用起来比较在意的几件事

- **片源按速度排**：详情页的「选择片源」按测速结果排序，快的在前，失败的标「测速失败」。
- **外部播放器可选**：自动探测本机 IINA / VLC / Infuse / Movist 等，「用外部播放器播放」会列出可用项，一个都没扫到就提示「未找到」；用外部播放器播放同样写进观看历史。
- **海报优先出图**：封面二进制存在 cache.db 的 `img` 表（同 URL 不再走网络），主进程抓图 12 路并发、8 秒超时，抓失败的地址记 30 分钟负缓存（免得每次进页面都为几张坏图重试）；实测美日韩剧一屏 33 张，冷启动 8.5 秒铺满、二次进入 0.3 秒。
- **多连接并行预取**：采集站 CDN 普遍按单连接限速（实测同一批分片单连接 0.45 MB/s、6 路 2.5 MB/s），而 hls.js 点播是逐片串行拉的，所以会卡；这里用 5 路并发把后续 12 片提前抓进内存，hls.js 要的时候直接命中，失败自动回退普通加载。设置里可关。
- **插播广告自动跳过**：不少片源会把十几秒的博彩 / 引流短片切成独立一段塞进正片 m3u8 中间，这里在 hls.js 的清单加载层按「不连续点分组 + 短组 + 时长杂乱」识别并整段摘掉，播放页会提示「已跳过 N 段，约 M 秒」；只处理点播，直播不动，设置里可关。
- **AI 剧情分析在详情页**：不进播放页，避免边看边被剧透。
- **不喜欢 · 拉黑**：详情页一点，同名片在所有列表里消失（按片名匹配，覆盖 9 个站），收藏页「黑名单」tab 可逐条移除或清空。
- **只看没看过的**：首页、热播、独播、纪录片、豆瓣、资源库、B站、美日韩剧这些列表都会过滤掉「已看 + 已拉黑」；搜索页刻意保留全量，方便临时找片源。

![详情页](shots/detail.png)

---

## 技术栈

Electron 44 + React 19 + TypeScript + Vite + zustand + react-router，播放用 ArtPlayer + hls.js，解析用 cheerio + iconv-lite，打包用 electron-vite / electron-builder。

主进程按「一个数据源一个 service」拆分（`src/main/services/`）：`hot` `exclusive` `doc` `douban` `catalog` `aiFind` `bili` `actors` `actorPhotos` `blocklist` `category` `cms` `search` `detail` `live` `parse` `streamResolve` …；渲染进程一页一个组件（`src/renderer/src/pages/`）。

## 跑起来

```bash
npm install          # 首次会顺带下载 Electron 二进制（走 npmmirror）
npm run dev          # 开发窗口（渲染进程热更新）
```

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动开发窗口 |
| `npm run dev:debug` | 同上，另开 CDP 调试端口 9222 |
| `npm run typecheck` | 主进程 + 渲染进程双工程类型检查 |
| `npm run build` | 产出 `out/`（main / preload / renderer） |
| `npm run selftest` | 端到端自检（起本地桩服务器 + 驱动窗口跑断言） |
| `npm run build:win` | electron-builder 打 Windows 安装包 / 免安装 zip |

### macOS 手工部署（本仓库的日常用法）

原仓库只发 Windows 产物，macOS 上是自己组装的 `.app`：`Contents/Resources/app/out` 放构建产物，`Contents/Resources/app/node_modules` 放依赖，ad-hoc 签名。改完代码的固定流程：

```bash
npm run typecheck && npm run build
pkill -f "TVBox Desktop.app/Contents/MacOS"
rm -rf "/Applications/TVBox Desktop.app/Contents/Resources/app/out"
cp -R out "/Applications/TVBox Desktop.app/Contents/Resources/app/out"
codesign --force --deep --sign - "/Applications/TVBox Desktop.app"
open -a "/Applications/TVBox Desktop.app"
```

调试时带 `--remote-debugging-port=9222 --remote-allow-origins='*'` 启动，就能用 CDP 直接 `Runtime.evaluate` 驱动界面。

## 数据放在哪

macOS：`~/Library/Application Support/TVBox Desktop/`

| 文件 | 内容 |
| --- | --- |
| `sites.json` / `sources.json` / `settings.json` | 影视源、订阅源、设置（含 AI Key，**不会**进仓库） |
| `home-cache` `hot-cache` `exclusive-cache` `doc-cache` `douban-cache` `verycd-cache` `bili-cache` `category-cache` | 各栏目的接口缓存，删掉重启即重抓 |
| `actors-cache` `actor-bio-cache` `actor-photo-cache` | 演员专题：名单、AI 资料、写真 / 剧照地址 |
| `blocklist.json` | 黑名单（只存片名，不存站点） |
| `history.json` / `favorites.json` | 观看历史、收藏 |

Windows 便携版同原版：配置与缓存在程序同级 `data\`。

## 已知限制

- **资源库**：单个筛选（类目 / 年份）站方只给到 5000 条、20 条一页，所以一页页翻到 250 页为止；类目只列叶子分类，父分类的聚合接口不可用（查回去常常只有 1 条）。
- **AI 找片**：模型只负责「想出片名」，可能给错；能否观看取决于本站片源是否收录，界面会分别标注。
- **豆瓣**：列表接口不返回总数，只能用固定 5 个页码的滑动窗口；单筛选上限 500 条（25 页）。
- **B站**：电影 / 电视剧等走 `pgc/season/index` 整库，全站热门等四个分区本来就是榜单接口，只有几十条。
- **演员资料**：生日、国籍、简介由 AI 生成，写真 / 剧照来自图片搜索，只作展示，可能有误。
- 所有第三方站点的接口都可能随时改动或限流，栏目会在失败时回落到缓存。

## 免责声明

本项目只做界面聚合与播放地址解析，不存储、不转码、不分发任何影视文件；内容版权归各平台与版权方所有。影视源与订阅由使用者自行添加，请遵守所在地法律与各站点服务条款，仅用于个人学习与技术研究。

## 致谢与许可

- 上游：[hgtuj5688/tvbox-desktop](https://github.com/hgtuj5688/tvbox-desktop)（界面骨架、订阅格式、播放器与解析）
- 播放器：[ArtPlayer](https://github.com/zhw2590582/ArtPlayer)、[hls.js](https://github.com/video-dev/hls.js)
- 许可：[MIT](LICENSE)