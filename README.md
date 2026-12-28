# 模组同步

<img src="assets/icon.png" alt="模组同步图标" width="96">

在 Folia 之间同步模组：支持三种同步方式，可在页面顶部选择（选择会记住）——

1. **使用 WebDAV 同步所有模组**：把本机用户安装的模组目录打包成 zip 连同清单上传到 WebDAV；另一台机器读取清单后把缺失或旧版的模组下载并交给宿主安装器（启用逐个走宿主原生确认）。
2. **从 JSON 文件导入并从官方模组市场下载**：导出/导入模组列表 JSON，导入后按官方模组市场（[`folium-compound.cielaniska.top`](https://folium-compound.cielaniska.top)）当前目录下载缺失/旧版模组。
3. **从 WebDAV 下载 JSON 并从官方模组市场下载**：把列表 JSON 上传到 WebDAV，或从 WebDAV 读取列表后走方式二的官方市场下载流程。

- **独立模组**（mod id `mod-sync`）：不依赖其他模组，放进模组目录启用即可。
- **装了并启用 Just-Enough-Setting 1.10+ 时**：会挂到 JES 的附加组件表，在 JES 设置界面里多出一栏「模组同步」；此时**不再显示独立首页页签**与「打开模组同步」命令（JES 设置里已经有同一页）。JES 未安装或未启用时仍显示独立首页「模组同步」与「打开模组同步」命令。
- **入口**：未安装/未启用 JES 时是首页整页「模组同步」+ 命令「打开模组同步」；装了并启用 JES 时是 JES 设置里的「模组同步」一栏。任何情况都保留模组设置面板里的设置区块（同步方式、自动启用、WebDAV 配置）与命令「导出模组列表 JSON」。
- **只增不减**：三种方式都只安装/更新，**不卸载、不停用**本机已有但列表/快照里没有的模组，也不按列表里的 `enabled: false` 去停用本机已启用的模组；不会删除 WebDAV 上的旧文件。

## 使用 WebDAV 同步所有模组（方式一）

先在页面顶部选择方式一，填写并保存 **WebDAV 配置**（地址、用户名、密码或应用密码、远程目录）：

- 地址仅支持 `https://`（`127.x`、`localhost`、`::1` 等本机回环地址允许 `http://`），不能带用户名/密码/查询参数；不跟随跳转。
- 远程目录默认 `mod-sync`，相对基础地址拼接；只允许字母、数字、点、下划线、连字符（可用 `/` 分多级）。
- 密码用宿主的 `secret` 设置字段（`webdavPassword`）保存：由系统凭据存储加密，不进设置值、配置导出、JSON 或日志；`main` 进程只在请求 WebDAV 时把它放进 Basic Auth 头。密码同时通过隐藏的 `secret` 字段 `webdavPasswordBinding` 绑定到规范化后的服务地址、账号与密码哈希：切换地址、改变账号、导入设置或旧版本没有绑定时，密码请求会暂停，直到重新输入密码或在页面里明确确认把已保存密码改绑到当前地址和账号。用户名和远程目录存在普通设置里。留空用户名与密码时不带认证头。

远程目录布局（全部位于 `<WebDAV 地址><远程目录>/` 下）：

```text
folia-mod-list.json         # 方式三用的模组列表 JSON（folia-mod-list v1）
mod-sync-manifest.json      # 方式一的模组快照清单（folia-mod-snapshot v1）
mods/<id>-<version>.zip     # 每个用户安装模组的目录 zip
```

`mod-sync-manifest.json` 示例：

```json
{
  "format": "folia-mod-snapshot",
  "version": 1,
  "exportedAt": "2026-12-26T09:30:00.000Z",
  "mods": [
    {
      "id": "just-enough-setting",
      "version": "1.10.0",
      "enabled": true,
      "file": "just-enough-setting-1.10.0.zip",
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "size": 838568
    }
  ]
}
```

- **「上传全部模组（N 个）」**：读取本机用户安装的模组（含 `mod-sync` 自身），逐个把模组根目录打成 zip 上传到 `mods/<id>-<version>.zip`，成功上传的写入 `mod-sync-manifest.json`（含每个包的 SHA-256 与启用状态）。zip 由主进程用 Node 内置 `zlib` 生成，限制与宿主安装器一致（单包 ≤64MB、≤2000 文件、总解压 ≤64MB、单文件 ≤32MB；跳过符号链接）。本机目录缺失/打包时文件已消失（ENOENT）或超过宿主限制的模组会**跳过并继续**上传其余模组，界面与提示会列出被跳过的模组和原因（它们不会进入清单）；WebDAV 网络/认证/清单写入失败则停止且不覆盖旧清单；全部被跳过时不写空清单。不删除远端旧 zip。
- **「从 WebDAV 获取模组」**：读取并严格校验远端清单（format/version、id/version 规则、`file` 必须等于 `<id>-<version>.zip`、SHA-256 64 位十六进制、无重复 id），对照本机已装模组生成计划：缺失的安装、旧版更新、同版本已是最新、本机版本更新则跳过（本机清单外的模组不动）。
- **「从 WebDAV 下载并安装（N 项）」**：逐项下载 `mods/<id>-<version>.zip` 并核对清单里的 SHA-256（不符不落盘），写入本模组缓存后交给宿主 `installModFromZip`，安装成功后删除缓存包；按清单 `enabled` 与「导入后按列表启用模组」开关逐个调用宿主启用（每个都会弹原生确认窗，可取消，取消不算失败）。单项失败会继续后面的项；`mod-sync` 自身的更新排到整批最后（避免宿主重载本客户端打断后续项）。

## 从 JSON 文件导入并从官方市场下载（方式二）

### 导出的 JSON 格式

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
- 导出时按 `id` 去重并排序；`version` 是导出机器上安装的版本，仅供记录，导入时不使用。

### 导入时的行为

1. 校验文件：不超过 256KB、合法 JSON、`format` 为 `folia-mod-list`、`version` ≤ 1（更新版本会提示升级本模组）、最多 500 项、`id` 符合宿主模组 id 规则；未知字段忽略，重复 `id` 以第一条为准。不信任列表里的任何地址或哈希（格式里也没有），只按 `id` 去官方目录解析目标版本与下载地址。
2. 拉官方目录（`GET https://folium-compound.cielaniska.top/catalog.json`，同源 `/downloads/` 才算有效的下载地址）：本地缓存 10 分钟（ETag 协商、`If-None-Match` 304 续期）；断网或目录失效时会退回旧缓存并在界面标出「可能是缓存」；完全没有缓存时显示错误与「重试」。读取已安装模组列表失败时同样显示错误与重试，不会拿空列表硬算计划。
3. 逐项算计划（目标版本永远是官方目录的当前版本）：`install`（未装）、`update`（旧版）、`uptodate`（同版本）、`newer`（本机更新，跳过）、`not-found`（目录没有，跳过）。
4. 点「开始同步（N 项）」后串行执行：`sync.download` 下载到本模组缓存并核对官方目录声明的 SHA-256 → `installModFromZip` 交宿主安装 → 清除缓存 → 按 `enabled` 与「导入后按列表启用模组」调 `setModEnabled`（每个弹原生确认窗，取消记「取消确认」不算失败）。单项失败继续后面的项。

## 从 WebDAV 下载 JSON 并从官方市场下载（方式三）

- **「上传当前列表 JSON 到 WebDAV」**：把当前用户安装的模组列表（与方式二导出相同的 `folia-mod-list` v1 白名单格式）PUT 到 `<WebDAV 地址><远程目录>/folia-mod-list.json`。
- **「从 WebDAV 下载 JSON」**：从同一路径读取 JSON（≤256KB），校验格式后进入方式二的官方目录计划表与「开始同步」流程；官方市场下载与启用规则完全同方式二。

## 权限与边界

`mod.json` 只声明一个权限：

- **`filesystem.data`**：需要 `api.storage.paths.cache`，用来放官方目录缓存（`catalog.json`）与下载的模组包缓存（`packages/`）；也用于只读扫描和打包 `userData/mods`。

对宿主的接触面（都写在这里，没有别的）：

- **只读扫描 `userData/mods`**：`filesystem.data` 只给到本模组的 cache 路径（`userData/mods-cache/mod-sync`），主进程从 cache 路径向上两级反推 `userData`，再只读扫描 `userData/mods/*/mod.json`（跳过点开头目录，兼容唯一一层嵌套目录），并在方式一上传时**只读**这些目录的内容来生成 zip。与已签名模组 `mod-market` 的同一条约定。**不写 `userData/mods`、不删目录、不改任何模组文件**。
- **使用宿主预加载的模组面板桥 `window.electron.mods`**：`listMods()`、`installModFromZip(zipPath)`、`setModEnabled(id, true)`。现有公开的 `folium.*` 契约里没有安装/启用/列模组的 API，这是已签名模组 `mod-market 1.0.2` 正在使用的同一条路径。不调用宿主私有窗口桥、不通过 `ipcRenderer` 直接发未公开通道。
- **不碰 `mod-system.json`**：模组启用状态只经 `window.electron.mods.setModEnabled` 走宿主自己的确认与写入；不绕过或模拟原生确认窗；不直接读写 `userData/mod-system.json`。
- **网络行为**：
  - 官方市场 `https://folium-compound.cielaniska.top`：目录与下载都不跟随跳转（catalog 仅 304 协商例外，其余 3xx 一律拒绝）；下载地址必须是同源且 `/downloads/` 下（拒绝跨源、相对路径逃逸、带凭据的 URL）；封面字段也限制同源 `/previews/`；下载后强制核对目录声明的 SHA-256。
  - **用户配置的 WebDAV 服务器**（方式一、三）：仅 `https://`，本机回环地址（`127.x`/`localhost`/`::1`）允许 `http://`；所有请求不跟随跳转（3xx 拒绝）；只在用户点击上传/下载时连接；只访问配置地址 + 远程目录下的固定文件名与 `mods/<id>-<version>.zip`，不列出/不删除远端文件；Basic Auth 密码来自宿主加密 secret 字段 `webdavPassword`，并与规范化服务地址、账号及密码哈希绑定（`webdavPasswordBinding`）；地址/账号切换、导入设置或旧配置没有绑定时暂停带密码请求，直到重新输入或明确确认；不写日志、不进 RPC 返回值、不导出；上传内容为用户安装模组目录的 zip 与清单（方式一）或 `folia-mod-list` JSON（方式三），下载的 zip 核对清单 SHA-256 后才交给宿主安装器。
  - 不连接任何其他主机，不发送本机路径、凭据或未在界面说明的数据。

## 与 JES 的附加组件约定（可选）

装了 Just-Enough-Setting 1.10+ 时，JES 会读取 `globalThis[Symbol.for('jes.addons.v1')]` 附加组件表（形状与 JES 的 `lib/addons.mjs` 相同：`{ version: 1, addons: Map, register(def) → { dispose }, subscribe, list }`）。本模组注册 `{ id: 'mod-sync', label: { 'zh-CN': '模组同步', en: 'Mod Sync' }, order: 20, mount(container, ctx) }`，把同一张页面按 `ctx.variant` 画进 JES 交过来的容器；没有 JES 时这份对象只是挂在 `globalThis` 上的惰性注册表，不产生副作用。不读 JES 的内部数据，也不要求 JES 存在；停用本模组时 `dispose()` 会把它从表里注销。启动时会通过宿主模组列表检查 `just-enough-setting` 是否已启用：已启用则不注册独立首页页签与「打开模组同步」命令，只保留 JES 里的一栏；未安装或未启用时照常显示独立页。

## 安装

1. 把本模组目录（整个目录，不含 `assets/`）放进 Folia 的模组目录（`<userData>/mods/mod-sync`，通常是 `%APPDATA%\Folia\mods\mod-sync`）；
2. 打开 Folia 的模组面板，启用「模组同步」——原生确认窗会列出它申请的 `filesystem.data` 权限，确认即可；
3. 到独立首页「模组同步」页（装了并启用 JES 时到 JES 设置里的「模组同步」一栏；也可在模组面板本模组的设置区块）选择同步方式并操作。

> 在同一台机器验证方式一：先上传到 WebDAV，换一台机器（或先备份/删掉模组后）用「从 WebDAV 获取模组」恢复。下载页会先列出计划表，确认无误后再点开始。

## 仓库结构

`main` 分支就是最新版本（1.1.1）的模组目录：根目录下的 `mod.json`、`main.cjs`、`client.mjs` 就是可安装的模组本体，整个目录（不含 `assets/` 与 `LICENSE`、`README.md`、`preview.png` 等仓库文件——保留也无妨，宿主只读 `mod.json` 指定的入口）放进 Folia 的模组目录即可。每个历史版本对应一个同名分支，分支内容是该版本的完整快照、不再改动；同名 tag 指向同一提交。

- `main.cjs`：主进程（Node）。拉官方目录（缓存 / ETag / 离线回退）、规范化并校验目录条目、下载 zip 并核对 SHA-256、下载/清理缓存、只读扫描 `userData/mods`；WebDAV 客户端（配置校验、Basic Auth、MKCOL/PUT/GET、错误映射）、用内置 `zlib` 打包模组目录 zip、校验快照清单、读写列表/快照/模组包缓存。
- `client.mjs`：渲染进程。三种同步方式选择与设置、WebDAV 配置表单（密码只写 secret，不回显）、导出/导入 JSON 的纯函数与校验、导入计划、串行执行、WebDAV 上传/下载流程、DOM 界面与样式、宿主入口注册（未启用 JES 时的首页整页与打开命令、设置区块、导出命令）、JES 附加组件注册。
- `assets/icon.svg`、`assets/icon.png`：图标（用于仓库/提交展示，不进模组运行时）。

## 版本表

| 版本 | 说明 |
| --- | --- |
| 1.1.1 | 复审修复：WebDAV 密码与用户确认的规范化服务地址、账号和密码哈希绑定；切换地址/账号、导入设置或旧配置无绑定时暂停带密码的 WebDAV 请求，需重新输入或明确确认改绑；旧版裸密码不发送；封面代理等其余功能不变。 |
| 1.1.0 | 新增「同步方式选择」：WebDAV 同步所有模组（上传/下载 zip + 清单）、从 JSON 文件导入并从官方市场下载、从 WebDAV 下载 JSON 并从官方市场下载；同步方式可记住；WebDAV 配置与加密密码存储；设置区块补齐自动启用开关；装了并启用 JES 1.10+ 时隐藏独立首页页签与「打开模组同步」命令；本机打包失败/超限的模组上传时跳过并列出原因。 |
| 1.0.0 | 首个版本：导出/导入模组列表 JSON、按官方目录下载校验并交宿主安装、逐项原生确认启用、首页整页 / 设置区块 / 命令 / JES 1.10+ 附加组件一栏。 |

## 提交说明（权限说明/表单可直接用）

- **Permissions / 权限说明**：`filesystem.data` —— 用于本模组自己的缓存目录 `api.storage.paths.cache`（保存官方目录缓存、下载的模组包缓存与 WebDAV 下载缓存），并从该缓存路径向上两级推导出 `userData` 后**只读**扫描 `userData/mods/*/mod.json` 判断已安装模组、以及在用户点击「上传全部模组」时只读模组目录生成 zip（与已签名模组 `mod-market` 相同做法）；不写 `userData/mods`、不修改用户已有模组文件。其余不需要任何权限。embedOrigins：无；experimental：无。
- **额外使用的宿主预加载接口**：`window.electron.mods.listMods()` / `installModFromZip(path)` / `setModEnabled(id, true)`（模组面板预加载桥）。公开的 `folium.*` 契约尚未提供安装/启用/列出模组的 API；本模组沿用已签名模组 `mod-market 1.0.2` 的同一路径，安装由宿主安装器完成校验与落盘，启用每次都弹宿主原生确认窗（可取消），不直接读写 `userData/mods` 或 `mod-system.json`。
- **网络行为**：① 官方模组市场 `https://folium-compound.cielaniska.top`（`GET /catalog.json` 与同源 `/downloads/` 下的 zip），不跟随跳转，下载后核对目录声明的 SHA-256；② 用户主动配置的 WebDAV 服务器（仅 `https://`，本机回环地址允许 `http://`；不跟随跳转；仅在用户点击上传/下载时连接；使用 Basic Auth，密码保存在宿主加密 `secret` 字段并与服务地址/账号绑定，不写日志/不进导出；上传当前安装模组的 zip 与清单或模组列表 JSON，下载的包核对清单 SHA-256 后交宿主安装器）。不连接其他主机。
- **第三方库**：无。zip 打包使用 Node 内置 `zlib` 自行实现。

## 许可证

**AGPL-3.0**（[`LICENSE`](LICENSE) 是 FSF 的原文，未作改动）。本模组不捆绑第三方代码。
