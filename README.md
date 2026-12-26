# 模组同步

<img src="assets/icon.png" alt="模组同步图标" width="96">

把一台机器上已安装的模组清单导出成 JSON，在另一台机器的 Folia 里导入这个 JSON 后，按**官方模组市场**（[`folium-compound.cielaniska.top`](https://folium-compound.cielaniska.top)）自动下载、校验并交给宿主安装器安装缺失或旧版的模组；列表里标记为启用的模组会逐个调用宿主启用（每个都会弹宿主自带的原生确认窗，可取消）。

- **独立模组**（mod id `mod-sync`）：不依赖任何其他模组，放进模组目录启用即可。
- **装了 Just-Enough-Setting 1.10+ 时**：同时会挂到 JES 的附加组件表，在 JES 的设置界面里多出一栏「模组同步」（同一张页面，紧凑排版）。
- **入口**：首页整页「模组同步」；模组设置面板里的设置区块（`autoEnable` 开关）；命令面板的「打开模组同步」与「导出模组列表 JSON」。
- **只增不减**：导入只安装/更新列表里列出且官方目录里有的模组；**不卸载、不停用**本机已有但列表里没有的模组，也不按列表里的 `enabled: false` 去停用本机已启用的模组。

## 导出的 JSON 格式

```json
{
  "format": "folia-mod-list",
  "version": 1,
  "exportedAt": "2026-12-26T09:30:00.000Z",
  "mods": [
    { "id": "just-enough-setting", "version": "1.10.0", "enabled": true },
    { "id": "just-enough-setting-steam", "version": "1.0.0", "enabled": true },
    { "id": "sample-lyrics", "version": "0.4.1", "enabled": false }
  ]
}
```

- **只导出用户自己安装的模组**：扫描 `userData/mods`（不含内置 `resources/mods`、不含仓库 `mods/` 开发版）。`enabled` 来自宿主 `window.electron.mods.listMods()` 的当前启用状态。
- **只含白名单字段** `id / version / enabled`：不含路径、错误、签名、token、cookie 等任何凭据或本机信息。
- 导出时按 `id` 去重并排序；`version` 是导出机器上安装的版本，仅供记录，**导入时不使用**（见下）。

## 导入时的行为

1. 校验文件：不超过 256KB、合法 JSON、`format` 为 `folia-mod-list`、`version` ≤ 1（更新版本的列表会提示升级本模组）、最多 500 项、`id` 符合宿主模组 id 规则；未知字段忽略，重复 `id` 以第一条为准。**不信任列表里的任何地址或哈希**（格式里也没有），只按 `id` 去官方目录解析目标版本与下载地址。
2. 拉官方目录（`GET https://folium-compound.cielaniska.top/catalog.json`，同源 `/downloads/` 才算有效的下载地址）：本地缓存 10 分钟（ETag 协商、`If-None-Match` 304 续期）；断网或目录失效时会退回旧缓存并在界面标出「可能是缓存」；完全没有缓存时显示错误与「重试」。读取已安装模组列表失败时同样显示错误与重试，不会拿空列表硬算计划。
3. 逐项算计划（目标版本永远是官方目录的当前版本）：
   - `install`：本机 `userData/mods` 里没有 → 下载安装；
   - `update`：本机版本低于官方当前版本 → 下载更新（列表里记的版本与官方不同时会在操作栏注明）；
   - `uptodate`：本机版本与官方当前版本相同 → 不下载；若列表 `enabled: true` 且当前未启用且设置了允许启用，则请求宿主启用；
   - `newer`：本机版本比官方当前版本还新 → 跳过；
   - `not-found`：官方目录里没有这个 `id` → 跳过并在状态栏说明。
4. 点「开始同步（N 项）」后**串行**执行（避免并发安装互相打断）：
   - `sync.download`：主进程把 zip 下到本模组缓存目录（`api.storage.paths.cache`，上限 64MB），核对官方目录声明的 SHA-256，先写 `.part` 再改名；哈希不符的包不会落盘，错误显示在该项状态里。
   - 把本地 zip 的绝对路径交给宿主安装器 `window.electron.mods.installModFromZip(path)`（zip 体积上限、zip-slip、清单校验、暂存、原子替换由宿主完成）。
   - `sync.dropPackage`：安装成功后清掉缓存 zip（失败会保留，下次按哈希命中缓存复用）；再按列表 `enabled` 与设置里的 `autoEnable` 决定是否请求启用。
   - 启用走 `window.electron.mods.setModEnabled(id, true)`：**每一项都会弹宿主原生确认窗**；用户点取消返回 `enable-declined`，该项标为「已安装，未启用（取消确认）」，**不算失败**，继续下一项。
   - 单项失败（下载失败、哈希不符、宿主安装器拒绝、启用报错）会在该项标红并继续后面的项；全部结束后显示汇总并 toast。

## 权限与边界

`mod.json` 只声明一个权限：

- **`filesystem.data`**：需要 `api.storage.paths.cache`，用来放官方目录缓存（`catalog.json`）与下载的模组包缓存（`packages/<id>-<version>.zip`）。

对宿主的接触面（都写在这里，没有别的）：

- **只读扫描 `userData/mods`**：`filesystem.data` 只给到本模组的 cache 路径（`userData/mods-cache/mod-sync`），为了知道「本机已经装了哪些模组」，主进程从 cache 路径向上两级反推 `userData`，再只读扫描 `userData/mods/*/mod.json`（跳过点开头目录，兼容唯一一层嵌套目录）。与已签名模组 `mod-market` 的同一条约定。只读：**不写 `userData/mods`、不删目录、不改任何模组文件**。
- **使用宿主预加载的模组面板桥 `window.electron.mods`**：`listMods()`、`installModFromZip(zipPath)`、`setModEnabled(id, true)`。现有公开的 `folium.*` 契约里没有安装/启用/列模组的 API，这是已签名模组 `mod-market 1.0.2` 正在使用的同一条路径（请审核时按该先例核对）。本模组不调用宿主私有窗口桥（`setMainWindow*` 等）、不通过 `ipcRenderer` 直接发未公开通道。
- **不碰 `mod-system.json`**：模组启用状态只经 `window.electron.mods.setModEnabled` 走宿主自己的确认与写入；不绕过或模拟原生确认窗；不直接读写 `userData/mod-system.json`。
- **网络只连官方市场** `https://folium-compound.cielaniska.top`：目录与下载都不跟随跳转（catalog 仅 304 协商例外，其余 3xx 一律拒绝）；下载地址必须是同源且路径在 `/downloads/` 下（拒绝跨源、相对路径逃逸、带用户名/密码的 URL）；封面字段也限制同源 `/previews/`。不连任何其他主机，不发送本机模组列表或任何凭据。

## 与 JES 的附加组件约定（可选）

装了 Just-Enough-Setting 1.10+ 时，JES 会读取 `globalThis[Symbol.for('jes.addons.v1')]` 附加组件表（形状与 JES 的 `lib/addons.mjs` 相同：`{ version: 1, addons: Map, register(def) → { dispose }, subscribe, list }`）。本模组在自己的 `client.mjs` 里注册 `{ id: 'mod-sync', label: { 'zh-CN': '模组同步', en: 'Mod Sync' }, order: 20, mount(container, ctx) }`，把同一张页面按 `ctx.variant` 画进 JES 交过来的容器；没有 JES 时这份对象只是挂在 `globalThis` 上的惰性注册表，不产生副作用。不读 JES 的内部数据，也不要求 JES 存在；停用本模组时 `dispose()` 会把它从表里注销。

## 安装

1. 把本模组目录（整个目录，不含 `assets/`）放进 Folia 的模组目录（`<userData>/mods/mod-sync`，通常是 `%APPDATA%\Folia\mods\mod-sync`）；
2. 打开 Folia 的模组面板，启用「模组同步」——原生确认窗会列出它申请的 `filesystem.data` 权限，确认即可；
3. 到首页「模组同步」页（或命令面板搜「模组同步」）导出/导入 JSON。

> 在同一台机器验证：先导出 JSON → 删掉/换一台机器 → 导入。导入页会先列出计划表，确认无误后再点「开始同步」。

## 仓库结构

`main` 分支就是最新版本（1.0.0）的模组目录：根目录下的 `mod.json`、`main.cjs`、`client.mjs` 就是可安装的模组本体，整个目录（不含 `assets/` 与 `LICENSE`、`README.md`、`preview.png` 等仓库文件——保留也无妨，宿主只读 `mod.json` 指定的入口）放进 Folia 的模组目录即可。每个历史版本对应一个同名分支，分支内容是该版本的完整快照、不再改动；同名 tag 指向同一提交。

- `main.cjs`：主进程（Node）。拉官方目录（缓存 / ETag / 离线回退）、规范化并校验目录条目、下载 zip 并核对 SHA-256、下载/清理缓存、只读扫描 `userData/mods`。
- `client.mjs`：渲染进程。导出/导入 JSON 的纯函数与校验、导入计划、串行执行、DOM 界面与样式、宿主入口注册（首页整页 / 设置区块 / 命令）、JES 附加组件注册。
- `assets/icon.svg`、`assets/icon.png`：图标（用于仓库/提交展示，不进模组运行时）。

## 版本表

| 版本 | 说明 |
| --- | --- |
| 1.0.0 | 首个版本：导出/导入模组列表 JSON、按官方目录下载校验并交宿主安装、逐项原生确认启用、首页整页 / 设置区块 / 命令 / JES 1.10+ 附加组件一栏。 |

## 提交说明（权限说明/表单可直接用）

- **Permissions / 权限说明**：`filesystem.data` —— 用于本模组自己的缓存目录 `api.storage.paths.cache`（保存官方目录缓存与下载的模组包缓存），并从该缓存路径向上两级推导出 `userData` 后**只读**扫描 `userData/mods/*/mod.json` 来判断本机已安装的模组（与已签名模组 `mod-market` 相同做法）；不写 `userData/mods`、不修改用户已有模组文件。其余不需要任何权限，不联网到官方市场以外的主机。
- **额外使用的宿主预加载接口**：`window.electron.mods.listMods()` / `installModFromZip(path)` / `setModEnabled(id, true)`（模组面板预加载桥）。公开的 `folium.*` 契约尚未提供安装/启用/列出模组的 API；本模组沿用已签名模组 `mod-market 1.0.2` 的同一路径，安装由宿主安装器完成校验与落盘，启用每次都弹宿主原生确认窗（可取消），不直接读写 `userData/mods` 或 `mod-system.json`。
- **网络**：仅访问 `https://folium-compound.cielaniska.top`（`GET /catalog.json` 与同源 `/downloads/` 下的 zip），下载后强制核对目录声明的 SHA-256。

## 许可证

**AGPL-3.0**（[`LICENSE`](LICENSE) 是 FSF 的原文，未作改动）。本模组不捆绑第三方代码。
