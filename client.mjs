// mods/mod-sync/client.mjs
// 模组同步的渲染端：首页整页「模组同步」、设置区块（显示在模组窗口该模组的设置行/详情里）、
// 命令面板命令，以及装了 Just-Enough-Setting 1.10+ 时注册给 JES 的一栏「模组同步」。
//
// 做的事：
//   - 导出：读 userData/mods 下用户安装的模组（main 的 sync.installed）+ 宿主 listMods 的启用状态，
//     生成 `folia-mod-list` JSON（只含 id / version / enabled）并下载或复制到剪贴板；
//   - 导入：读 JSON、校验格式，按 id 去官方模组目录（main 的 sync.catalog）解析当前版本，
//     逐项下载（sync.download，main 校验 SHA-256）→ 把本地 zip 交给宿主安装器
//     （window.electron.mods.installModFromZip）→ 列表里 enabled=true 的项再逐个调
//     window.electron.mods.setModEnabled（宿主会弹原生确认窗，取消即保持禁用）。
//
// 安装/启用/已装列表没有公开的 folium.* 契约，这里沿用已签名模组 mod-market 的同一条路径：
// window.electron.mods 的模组面板预加载桥。不写 userData/mods、不碰 mod-system.json、不绕过确认。

export const MOD_VERSION = '1.0.0';
export const MOD_LIST_FORMAT = 'folia-mod-list';
export const MOD_LIST_VERSION = 1;
export const MOD_LIST_MAX_BYTES = 256 * 1024;
export const MOD_LIST_MAX_ITEMS = 500;
export const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

const JES_ADDON_SYMBOL = Symbol.for('jes.addons.v1');
/** 本模组自己的 id：同步列表里如果包含它自己且要更新，放到整批最后。 */
const SELF_MOD_ID = 'mod-sync';

// ---------------------------------------------------------------- 文案

const TEXT = Object.freeze({
  'zh-CN': {
    'title': '模组同步',
    'subtitle': '把已安装的模组列表导出成 JSON，在另一台机器导入后从官方模组市场自动下载并安装。',
    'export.title': '导出模组列表',
    'export.summary': '将导出 {count} 个用户安装的模组（不含内置与仓库开发版模组）。',
    'export.empty': '没有可导出的用户安装模组。',
    'export.button': '导出 JSON 文件',
    'export.copy': '复制 JSON',
    'export.copied': '已复制到剪贴板',
    'export.copyFailed': '复制失败，请改用「导出 JSON 文件」',
    'export.done': '已导出 {count} 个模组',
    'export.failed': '导出失败：{error}',
    'export.fileName': 'folia-mod-list-{stamp}.json',
    'import.title': '导入模组列表',
    'import.hint': '选择之前导出的 folia-mod-list JSON 文件。导入只会按模组 id 从官方模组市场解析并下载，不会使用文件里的任何地址或哈希；不会卸载或停用本机已有的模组。',
    'import.choose': '选择 JSON 文件…',
    'import.meta': '来自 {exportedAt} · 共 {count} 个模组',
    'import.metaUnknown': '未知导出时间',
    'import.reading': '正在读取官方模组目录…',
    'import.running': '正在同步…',
    'import.catalogError': '读取官方模组目录失败：{error}',
    'import.installedError': '读取已安装模组列表失败：{error}',
    'import.retry': '重试',
    'import.catalogStale': '当前使用的是缓存里的官方目录，可能不是最新。',
    'import.colMod': '模组',
    'import.colList': '列表版本',
    'import.colTarget': '官方版本',
    'import.colAction': '操作',
    'import.colStatus': '状态',
    'import.action.install': '安装',
    'import.action.update': '更新',
    'import.action.uptodate': '已是最新',
    'import.action.notFound': '官方目录无此模组（跳过）',
    'import.action.newer': '本机版本较新（跳过）',
    'import.versionNote': '列表里是 v{list}，官方当前是 v{target}',
    'import.confirmHint': '安装/更新后按列表里的启用状态逐个请求启用——宿主会为每个模组弹一次原生确认窗，可以取消。',
    'import.start': '开始同步（{count} 项）',
    'import.nothing': '没有需要安装或更新的模组',
    'import.finished': '同步完成：安装 {installed} · 更新 {updated} · 启用 {enabled} · 已是最新 {uptodate} · 跳过 {skipped} · 失败 {failed}',
    'import.finishedToast': '模组同步完成：安装 {installed}，更新 {updated}，失败 {failed}',
    'import.noBridge': '没有检测到宿主的模组面板接口（旧版 Folia？），无法安装或启用模组。',
    'status.pending': '等待',
    'status.downloading': '下载中…',
    'status.installing': '安装中…',
    'status.enabling': '等待确认启用…',
    'status.doneEnabled': '已安装并启用',
    'status.doneDisabled': '已安装（保持禁用）',
    'status.doneUpdatedEnabled': '已更新并启用',
    'status.doneUpdatedDisabled': '已更新（保持禁用）',
    'status.doneDeclined': '已安装，未启用（取消确认）',
    'status.uptodateEnabled': '已是最新（已启用）',
    'status.uptodate': '已是最新',
    'status.uptodateDeclined': '已是最新，未启用（取消确认）',
    'status.notFound': '跳过（官方目录无此模组）',
    'status.newer': '跳过（本机版本较新）',
    'status.failed': '失败：{error}',
    'status.enableFailed': '已安装，启用失败：{error}',
    'settings.autoEnable': '导入后按列表启用模组',
    'settings.autoEnableHint': '开启时，列表里 enabled=true 的模组在安装/更新后会调用宿主启用（每个都会弹原生确认窗，可取消）。关闭则只下载安装。',
    'command.open': '打开模组同步',
    'command.openDesc': '打开模组同步页：导出当前模组列表，或导入 JSON 并自动下载官方模组。',
    'command.export': '导出模组列表 JSON',
    'command.exportDesc': '把当前用户安装的模组列表导出成 JSON 文件。',
    'error.modlist-invalid': '不是有效的模组列表文件',
    'error.modlist-too-large': '文件太大（超过 256 KB）',
    'error.modlist-not-json': '文件内容不是 JSON',
    'error.modlist-bad-format': '不是模组同步导出的 JSON（format 不对）',
    'error.modlist-newer-version': '这个列表来自更新版本的模组同步，请先升级本模组',
    'error.modlist-too-many': '列表里的模组太多了（最多 500 个）',
    'error.modlist-bad-entry': '列表里有格式不对的模组条目',
    'error.no-bridge': '宿主没有提供模组面板接口',
    'error.catalog-http': '官方目录请求失败（HTTP {value}）',
    'error.catalog-redirect-blocked': '读取官方目录时发生跳转，已拒绝（不跟随到官方站以外）',
    'error.catalog-timeout': '读取官方目录超时',
    'error.catalog-offline': '读取官方目录失败（网络不可用）',
    'error.catalog-not-json': '官方目录不是 JSON',
    'error.catalog-unexpected-format': '官方目录格式不对',
    'error.catalog-too-large': '官方目录太大',
    'error.download-bad-id': '模组 id 不合法',
    'error.download-bad-url': '官方目录里的下载地址不合法（不是本站 /downloads/）',
    'error.download-no-checksum': '官方目录缺少 SHA-256 校验值',
    'error.download-http': '下载失败（HTTP {value}）',
    'error.download-redirect-blocked': '下载地址发生跳转，已拒绝（只接受官方站 /downloads/ 直接返回的包）',
    'error.download-too-large': '安装包超过 64 MB 上限',
    'error.download-empty': '下载到的安装包是空的',
    'error.download-checksum-mismatch': '安装包 SHA-256 校验不一致，已丢弃',
    'error.download-timeout': '下载超时',
    'error.download-failed': '下载失败：{value}',
    'error.download-bad-path': '清理缓存时路径不合法',
    'error.download-outside-cache': '拒绝清理缓存目录以外的文件',
    'error.mod-system-disabled': '模组系统没有开启',
    'error.install-not-zip': '不是 zip 安装包',
    'error.install-too-large': '安装包太大',
    'error.install-too-many-files': '安装包里的文件太多',
    'error.install-unsafe-path': '安装包里有不安全的路径',
    'error.install-empty-zip': '安装包是空的',
    'error.install-corrupt-zip': '安装包已损坏',
    'error.install-no-manifest': '安装包里没有 mod.json',
    'error.install-invalid-manifest': '安装包里的 mod.json 不合法',
    'error.install-main-missing': '安装包里缺少声明的 main 入口',
    'error.install-client-missing': '安装包里缺少声明的 client 入口',
    'error.install-community-off': '社区模组开关已关闭，不能安装这个模组',
    'error.mod-content-unverifiable': '模组目录无法计算内容摘要',
    'error.untrusted-sender': '请求来源不被宿主信任',
    'error.enable-declined': '已取消启用确认',
    'error.storage-paths-unavailable': '读不到模组缓存目录',
    'error.installed-unavailable': '读不到已安装模组列表',
    'error.unknown': '未知错误：{value}',
  },
  en: {
    'title': 'Mod Sync',
    'subtitle': 'Export your installed mod list as JSON, then import it on another machine to download and install them from the official mod market.',
    'export.title': 'Export mod list',
    'export.summary': 'Will export {count} user-installed mods (built-in and repo dev mods excluded).',
    'export.empty': 'No user-installed mods to export.',
    'export.button': 'Export JSON file',
    'export.copy': 'Copy JSON',
    'export.copied': 'Copied to clipboard',
    'export.copyFailed': 'Copy failed; use “Export JSON file” instead',
    'export.done': 'Exported {count} mods',
    'export.failed': 'Export failed: {error}',
    'export.fileName': 'folia-mod-list-{stamp}.json',
    'import.title': 'Import mod list',
    'import.hint': 'Pick a previously exported folia-mod-list JSON file. Imports only resolve and download by mod id from the official market; no address or hash from the file is used. Existing mods are never uninstalled or disabled.',
    'import.choose': 'Choose JSON file…',
    'import.meta': 'Exported at {exportedAt} · {count} mods',
    'import.metaUnknown': 'unknown export time',
    'import.reading': 'Reading the official mod catalog…',
    'import.running': 'Syncing…',
    'import.catalogError': 'Could not read the official mod catalog: {error}',
    'import.installedError': 'Could not read the installed mod list: {error}',
    'import.retry': 'Retry',
    'import.catalogStale': 'Using a cached copy of the official catalog; it may be out of date.',
    'import.colMod': 'Mod',
    'import.colList': 'List version',
    'import.colTarget': 'Official version',
    'import.colAction': 'Action',
    'import.colStatus': 'Status',
    'import.action.install': 'Install',
    'import.action.update': 'Update',
    'import.action.uptodate': 'Up to date',
    'import.action.notFound': 'Not in official catalog (skip)',
    'import.action.newer': 'Local version is newer (skip)',
    'import.versionNote': 'list has v{list}, official has v{target}',
    'import.confirmHint': 'After install/update, mods enabled in the list are enabled one by one — the host shows a native confirmation dialog for each; you can cancel.',
    'import.start': 'Start sync ({count})',
    'import.nothing': 'Nothing to install or update',
    'import.finished': 'Done: {installed} installed · {updated} updated · {enabled} enabled · {uptodate} up to date · {skipped} skipped · {failed} failed',
    'import.finishedToast': 'Mod sync finished: {installed} installed, {updated} updated, {failed} failed',
    'import.noBridge': 'The host mod-panel bridge is unavailable (older Folia?), so mods cannot be installed or enabled.',
    'status.pending': 'Pending',
    'status.downloading': 'Downloading…',
    'status.installing': 'Installing…',
    'status.enabling': 'Waiting for enable confirmation…',
    'status.doneEnabled': 'Installed and enabled',
    'status.doneDisabled': 'Installed (left disabled)',
    'status.doneUpdatedEnabled': 'Updated and enabled',
    'status.doneUpdatedDisabled': 'Updated (left disabled)',
    'status.doneDeclined': 'Installed, not enabled (confirmation cancelled)',
    'status.uptodateEnabled': 'Up to date (enabled)',
    'status.uptodate': 'Up to date',
    'status.uptodateDeclined': 'Up to date, not enabled (confirmation cancelled)',
    'status.notFound': 'Skipped (not in official catalog)',
    'status.newer': 'Skipped (local version is newer)',
    'status.failed': 'Failed: {error}',
    'status.enableFailed': 'Installed, enabling failed: {error}',
    'settings.autoEnable': 'Enable mods after import',
    'settings.autoEnableHint': 'When on, mods with enabled=true in the list are enabled via the host after install/update (each shows a native confirmation dialog you can cancel). Off: only download and install.',
    'command.open': 'Open Mod Sync',
    'command.openDesc': 'Open the Mod Sync page to export your mod list or import a JSON and download mods from the official market.',
    'command.export': 'Export mod list JSON',
    'command.exportDesc': 'Export the user-installed mod list as a JSON file.',
    'error.modlist-invalid': 'Not a valid mod list file',
    'error.modlist-too-large': 'File too large (over 256 KB)',
    'error.modlist-not-json': 'File is not JSON',
    'error.modlist-bad-format': 'Not a Mod Sync export (format mismatch)',
    'error.modlist-newer-version': 'This list comes from a newer Mod Sync; update this mod first',
    'error.modlist-too-many': 'Too many mods in the list (500 max)',
    'error.modlist-bad-entry': 'The list contains a malformed mod entry',
    'error.no-bridge': 'The host mod-panel bridge is unavailable',
    'error.catalog-http': 'Official catalog request failed (HTTP {value})',
    'error.catalog-redirect-blocked': 'Official catalog request redirected; refused (never follows off the official site)',
    'error.catalog-timeout': 'Official catalog timed out',
    'error.catalog-offline': 'Official catalog unreachable (network)',
    'error.catalog-not-json': 'Official catalog is not JSON',
    'error.catalog-unexpected-format': 'Official catalog has an unexpected format',
    'error.catalog-too-large': 'Official catalog is too large',
    'error.download-bad-id': 'Invalid mod id',
    'error.download-bad-url': 'Invalid download URL in the catalog (must be same-origin /downloads/)',
    'error.download-no-checksum': 'Catalog entry has no SHA-256 checksum',
    'error.download-http': 'Download failed (HTTP {value})',
    'error.download-redirect-blocked': 'Download URL redirected; refused (only direct /downloads/ responses from the official site are accepted)',
    'error.download-too-large': 'Package exceeds the 64 MB limit',
    'error.download-empty': 'Downloaded package is empty',
    'error.download-checksum-mismatch': 'SHA-256 mismatch; package discarded',
    'error.download-timeout': 'Download timed out',
    'error.download-failed': 'Download failed: {value}',
    'error.download-bad-path': 'Invalid path while cleaning cache',
    'error.download-outside-cache': 'Refused to clean a file outside the cache directory',
    'error.mod-system-disabled': 'The mod system is off',
    'error.install-not-zip': 'Not a zip package',
    'error.install-too-large': 'Package is too large',
    'error.install-too-many-files': 'Package has too many files',
    'error.install-unsafe-path': 'Package contains an unsafe path',
    'error.install-empty-zip': 'Package is empty',
    'error.install-corrupt-zip': 'Package is corrupted',
    'error.install-no-manifest': 'Package has no mod.json',
    'error.install-invalid-manifest': 'mod.json in the package is invalid',
    'error.install-main-missing': 'Package is missing the declared main entry',
    'error.install-client-missing': 'Package is missing the declared client entry',
    'error.install-community-off': 'Community mods are off; this mod cannot be installed',
    'error.mod-content-unverifiable': 'Cannot compute the mod content digest',
    'error.untrusted-sender': 'Request sender is not trusted by the host',
    'error.enable-declined': 'Enable confirmation cancelled',
    'error.storage-paths-unavailable': 'Mod cache directory is unavailable',
    'error.installed-unavailable': 'Installed mod list is unavailable',
    'error.unknown': 'Unknown error: {value}',
  },
});

const resolveLocale = (locale) => {
  const raw = String(locale || '').toLowerCase();
  return raw.startsWith('zh') ? 'zh-CN' : 'en';
};

const currentLocale = () => {
  const docLang = typeof document !== 'undefined' ? document.documentElement?.lang : '';
  const navLang = typeof navigator !== 'undefined' ? navigator.language : '';
  return resolveLocale(docLang || navLang || 'en');
};

export const createTranslator = (locale) => {
  const lang = resolveLocale(locale || currentLocale());
  const t = (key, values) => {
    let template = (TEXT[lang] && TEXT[lang][key]) ?? TEXT.en[key] ?? key;
    if (values) {
      Object.keys(values).forEach((name) => {
        template = template.replaceAll(`{${name}}`, String(values[name]));
      });
    }
    return template;
  };
  t.locale = lang;
  return t;
};

/** 错误码（可能带 `:detail`）→ 人话；不认识的码原样显示。 */
export const describeError = (code, t) => {
  const raw = code === null || code === undefined ? '' : String(code);
  if (!raw) return t('error.unknown', { value: '' });
  const index = raw.indexOf(':');
  const base = index >= 0 ? raw.slice(0, index) : raw;
  const value = index >= 0 ? raw.slice(index + 1) : '';
  const key = `error.${base}`;
  const text = t(key, { value });
  return text === key ? raw : text;
};

// ---------------------------------------------------------------- 纯函数（JSON 格式 / 导入计划）

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const pad2 = (n) => String(n).padStart(2, '0');
const stampOf = (date) => `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}`;

/** 构造导出文档（只含白名单字段：id / version / enabled）。 */
export const buildModListDocument = (items, { exportedAt = new Date().toISOString() } = {}) => {
  const byId = new Map();
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (!isObject(item)) return;
    const id = String(item.id ?? '').trim();
    if (!MOD_ID_PATTERN.test(id)) return;
    byId.set(id, {
      id,
      version: String(item.version ?? '').slice(0, 32),
      enabled: item.enabled === true,
    });
  });
  const mods = [...byId.values()].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return { format: MOD_LIST_FORMAT, version: MOD_LIST_VERSION, exportedAt, mods };
};

export const serializeModList = (items, options) => JSON.stringify(buildModListDocument(items, options), null, 2);

/** 解析并校验导入的 JSON。返回 `{ ok:true, document }` 或 `{ ok:false, error }`。 */
export const parseModList = (text) => {
  if (typeof text !== 'string') return { ok: false, error: 'modlist-invalid' };
  if (text.length > MOD_LIST_MAX_BYTES) return { ok: false, error: 'modlist-too-large' };
  let raw;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { ok: false, error: 'modlist-not-json' };
  }
  if (!isObject(raw) || raw.format !== MOD_LIST_FORMAT) return { ok: false, error: 'modlist-bad-format' };
  const version = Number(raw.version);
  if (!Number.isInteger(version) || version < 1) return { ok: false, error: 'modlist-bad-format' };
  if (version > MOD_LIST_VERSION) return { ok: false, error: 'modlist-newer-version' };
  if (!Array.isArray(raw.mods)) return { ok: false, error: 'modlist-bad-format' };
  if (raw.mods.length > MOD_LIST_MAX_ITEMS) return { ok: false, error: 'modlist-too-many' };

  const seen = new Set();
  const mods = [];
  for (const item of raw.mods) {
    if (!isObject(item)) return { ok: false, error: 'modlist-bad-entry' };
    const id = String(item.id ?? '');
    if (!MOD_ID_PATTERN.test(id)) return { ok: false, error: 'modlist-bad-entry' };
    if (item.version !== undefined && item.version !== null && typeof item.version !== 'string') {
      return { ok: false, error: 'modlist-bad-entry' };
    }
    if (seen.has(id)) continue;
    seen.add(id);
    mods.push({
      id,
      version: String(item.version ?? '').slice(0, 32),
      enabled: item.enabled === true,
    });
  }
  return {
    ok: true,
    document: {
      format: MOD_LIST_FORMAT,
      version,
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
      mods,
    },
  };
};

/** 比较两个 X.Y.Z 版本；非语义化版本按 0 处理。 */
const compareVersions = (left, right) => {
  const parse = (value) => String(value ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] || 0;
    const y = b[index] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

/**
 * 把导入列表和本机现状（userData/mods 已装 + 宿主 listMods 状态）对照，算每一项要做什么。
 * 目标版本永远是官方 catalog 的当前版本（catalog 只保留最新版）。
 */
export const planImport = ({ entries, catalog = [], installed = [], hostMods = [] }) => {
  const catalogById = new Map();
  (catalog || []).forEach((entry) => {
    if (isObject(entry) && typeof entry.id === 'string') catalogById.set(entry.id, entry);
  });
  const installedById = new Map();
  (installed || []).forEach((item) => {
    if (isObject(item) && typeof item.id === 'string') installedById.set(item.id, item);
  });
  const hostById = new Map();
  (hostMods || []).forEach((item) => {
    if (isObject(item) && typeof item.id === 'string') hostById.set(item.id, item);
  });

  return (entries || []).map((item) => {
    const installedEntry = installedById.get(item.id);
    const hostEntry = hostById.get(item.id);
    const planItem = {
      id: item.id,
      name: item.id,
      listVersion: String(item.version ?? ''),
      enabled: item.enabled === true,
      targetVersion: null,
      installedVersion: installedEntry ? String(installedEntry.version ?? '') : null,
      currentlyEnabled: Boolean(hostEntry && hostEntry.enabled === true),
      action: 'not-found',
    };
    const entry = catalogById.get(item.id);
    if (!entry) return planItem;
    planItem.name = entry.name || item.id;
    planItem.targetVersion = String(entry.version ?? '');
    if (!planItem.installedVersion) {
      planItem.action = 'install';
    } else if (planItem.installedVersion === planItem.targetVersion) {
      planItem.action = 'uptodate';
    } else if (compareVersions(planItem.installedVersion, planItem.targetVersion) > 0) {
      planItem.action = 'newer';
    } else {
      planItem.action = 'update';
    }
    return planItem;
  });
};

/**
 * 串行执行导入计划。每项通过 onUpdate(item, { statusKey, params, tone }) 报告状态；
 * 返回 { results, summary }（summary 用于收尾汇总与 toast）。
 */
export const executeImportPlan = async ({ plan, catalogMods = [], rpc, bridge, autoEnable = true, t, onUpdate = () => {} }) => {
  const catalogById = new Map();
  (catalogMods || []).forEach((entry) => {
    if (isObject(entry) && typeof entry.id === 'string') catalogById.set(entry.id, entry);
  });
  const summary = { installed: 0, updated: 0, enabled: 0, uptodate: 0, skipped: 0, failed: 0 };
  const results = [];
  const report = (item, patch) => {
    try {
      onUpdate(item, patch);
    } catch {
      // 界面重画失败不影响同步本身
    }
  };
  const bridgeInstall = bridge && typeof bridge.installModFromZip === 'function' ? bridge.installModFromZip.bind(bridge) : null;
  const bridgeEnable = bridge && typeof bridge.setModEnabled === 'function' ? bridge.setModEnabled.bind(bridge) : null;

  const tryEnable = async (item) => {
    if (!bridgeEnable) {
      report(item, { statusKey: 'status.enableFailed', params: { error: describeError('no-bridge', t) }, tone: 'err' });
      return 'failed';
    }
    report(item, { statusKey: 'status.enabling', tone: 'info' });
    let answer;
    try {
      answer = await bridgeEnable(item.id, true);
    } catch (error) {
      answer = { ok: false, error: String(error?.message || error) };
    }
    if (answer && answer.ok === true) return 'enabled';
    if (answer && answer.error === 'enable-declined') return 'declined';
    report(item, { statusKey: 'status.enableFailed', params: { error: describeError(answer && answer.error, t) }, tone: 'err' });
    return 'failed';
  };

  // 更新 mod-sync 自己会让宿主重载本客户端；把它挪到最后，免得同一批里后面的项走已停用的旧客户端。
  const orderedPlan = [...(plan || [])];
  const selfIndex = orderedPlan.findIndex((item) => item.id === SELF_MOD_ID && (item.action === 'install' || item.action === 'update'));
  if (selfIndex >= 0 && selfIndex < orderedPlan.length - 1) {
    const [selfItem] = orderedPlan.splice(selfIndex, 1);
    orderedPlan.push(selfItem);
  }

  for (const item of orderedPlan) {
    if (item.action === 'not-found') {
      summary.skipped += 1;
      report(item, { statusKey: 'status.notFound', tone: 'muted' });
      results.push({ id: item.id, action: item.action, outcome: 'skipped' });
      continue;
    }
    if (item.action === 'newer') {
      summary.skipped += 1;
      report(item, { statusKey: 'status.newer', tone: 'muted' });
      results.push({ id: item.id, action: item.action, outcome: 'skipped' });
      continue;
    }
    if (item.action === 'uptodate') {
      summary.uptodate += 1;
      if (item.enabled && autoEnable && !item.currentlyEnabled) {
        const outcome = await tryEnable(item);
        if (outcome === 'enabled') {
          summary.enabled += 1;
          report(item, { statusKey: 'status.uptodateEnabled', tone: 'ok' });
          results.push({ id: item.id, action: item.action, outcome: 'enabled' });
        } else if (outcome === 'declined') {
          report(item, { statusKey: 'status.uptodateDeclined', tone: 'warn' });
          results.push({ id: item.id, action: item.action, outcome: 'declined' });
        } else {
          summary.failed += 1;
          results.push({ id: item.id, action: item.action, outcome: 'failed' });
        }
      } else {
        report(item, { statusKey: item.currentlyEnabled ? 'status.uptodateEnabled' : 'status.uptodate', tone: 'muted' });
        results.push({ id: item.id, action: item.action, outcome: 'uptodate' });
      }
      continue;
    }

    // install / update
    const entry = catalogById.get(item.id);
    if (!entry) {
      summary.failed += 1;
      report(item, { statusKey: 'status.failed', params: { error: t('status.notFound') }, tone: 'err' });
      results.push({ id: item.id, action: item.action, outcome: 'failed' });
      continue;
    }
    report(item, { statusKey: 'status.downloading', tone: 'info' });
    let downloaded;
    try {
      downloaded = await rpc('sync.download', {
        id: item.id,
        url: entry.download.url,
        sha256: entry.download.sha256,
        version: entry.version,
      });
    } catch (error) {
      downloaded = { ok: false, error: String(error?.message || error) };
    }
    if (!downloaded || downloaded.ok !== true || typeof downloaded.path !== 'string') {
      summary.failed += 1;
      report(item, { statusKey: 'status.failed', params: { error: describeError(downloaded && downloaded.error, t) }, tone: 'err' });
      results.push({ id: item.id, action: item.action, outcome: 'failed' });
      continue;
    }

    if (!bridgeInstall) {
      summary.failed += 1;
      report(item, { statusKey: 'status.failed', params: { error: describeError('no-bridge', t) }, tone: 'err' });
      results.push({ id: item.id, action: item.action, outcome: 'failed' });
      continue;
    }
    report(item, { statusKey: 'status.installing', tone: 'info' });
    let installAnswer;
    try {
      installAnswer = await bridgeInstall(downloaded.path);
    } catch (error) {
      installAnswer = { ok: false, error: String(error?.message || error) };
    }
    if (!installAnswer || installAnswer.ok !== true) {
      summary.failed += 1;
      report(item, { statusKey: 'status.failed', params: { error: describeError(installAnswer && installAnswer.error, t) }, tone: 'err' });
      results.push({ id: item.id, action: item.action, outcome: 'failed' });
      continue;
    }
    try {
      await rpc('sync.dropPackage', { path: downloaded.path });
    } catch {
      // 清理缓存失败不影响结果
    }
    if (item.action === 'install') summary.installed += 1;
    else summary.updated += 1;

    if (item.enabled && autoEnable) {
      const outcome = await tryEnable(item);
      if (outcome === 'enabled') {
        summary.enabled += 1;
        report(item, { statusKey: item.action === 'install' ? 'status.doneEnabled' : 'status.doneUpdatedEnabled', tone: 'ok' });
        results.push({ id: item.id, action: item.action, outcome: 'enabled' });
      } else if (outcome === 'declined') {
        report(item, { statusKey: 'status.doneDeclined', tone: 'warn' });
        results.push({ id: item.id, action: item.action, outcome: 'declined' });
      } else {
        summary.failed += 1;
        results.push({ id: item.id, action: item.action, outcome: 'failed' });
      }
    } else {
      report(item, { statusKey: item.action === 'install' ? 'status.doneDisabled' : 'status.doneUpdatedDisabled', tone: 'ok' });
      results.push({ id: item.id, action: item.action, outcome: 'disabled' });
    }
  }
  return { results, summary };
};

// ---------------------------------------------------------------- 与宿主 / JES 的桥

const readBridge = () => {
  try {
    if (typeof window === 'undefined') return null;
    return (window.electron && window.electron.mods) || null;
  } catch {
    return null;
  }
};

const readHostMods = async () => {
  const bridge = readBridge();
  if (!bridge || typeof bridge.listMods !== 'function') return [];
  try {
    const answer = await bridge.listMods();
    if (Array.isArray(answer)) return answer;
    if (answer && Array.isArray(answer.mods)) return answer.mods;
    return [];
  } catch {
    return [];
  }
};

/** JES 1.10+ 的附加组件注册表（与 JES lib/addons.mjs 同形状；谁先加载都可以）。 */
const getJesAddonRegistry = () => {
  const existing = globalThis[JES_ADDON_SYMBOL];
  if (existing && existing.version === 1 && existing.addons instanceof Map && typeof existing.register === 'function') {
    return existing;
  }
  const addons = new Map();
  const listeners = new Set();
  const emit = () => {
    [...listeners].forEach((listener) => {
      try {
        listener();
      } catch {
        // 订阅方出错不拖垮别人
      }
    });
  };
  const registry = {
    version: 1,
    addons,
    register(def) {
      if (!def || typeof def !== 'object') throw new Error('addon definition must be an object');
      const id = typeof def.id === 'string' ? def.id.trim() : '';
      if (!id) throw new Error('addon id must be a non-empty string');
      if (typeof def.mount !== 'function') throw new Error(`addon ${id}: mount must be a function`);
      const label = def.label && typeof def.label === 'object' ? { ...def.label } : { en: String(def.label ?? id) };
      const order = Number.isFinite(def.order) ? def.order : 500;
      const entry = { id, label, order, mount: def.mount };
      addons.set(id, entry);
      emit();
      let disposed = false;
      const handle = {
        dispose() {
          if (disposed) return;
          disposed = true;
          if (addons.get(id) === entry) {
            addons.delete(id);
            emit();
          }
        },
      };
      return handle;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list() {
      return [...addons.values()].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    },
  };
  globalThis[JES_ADDON_SYMBOL] = registry;
  return registry;
};

// ---------------------------------------------------------------- DOM 小工具

const el = (tag, style, ...children) => {
  const node = document.createElement(tag);
  if (style) Object.assign(node.style, style);
  children.forEach((child) => {
    if (child === null || child === undefined || child === false) return;
    node.append(child);
  });
  return node;
};

const clearNode = (node) => {
  if (typeof node.replaceChildren === 'function') node.replaceChildren();
  else node.childNodes = [];
};

const setText = (node, value) => {
  const text = value === null || value === undefined ? '' : String(value);
  if (node.textContent !== text) node.textContent = text;
};

const button = (labelText, primary = false) => {
  const node = el('button', null, labelText);
  node.type = 'button';
  node.className = primary ? 'fms-btn fms-primary' : 'fms-btn';
  return node;
};

const downloadText = (root, text, filename) => {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  root.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // 已释放
    }
  }, 4000);
};

const copyTextToClipboard = async (text) => {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 换退路
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    const host = document.body || document.documentElement;
    host.append(area);
    area.focus();
    if (typeof area.select === 'function') area.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    area.remove();
    return ok === true;
  } catch {
    return false;
  }
};

const CSS_TEXT = `
.fms-root { display:flex; flex-direction:column; gap:14px; width:100%; max-width:860px; margin:0 auto; box-sizing:border-box; font-family:var(--folium-font, inherit); font-size:13px; line-height:1.55; color:inherit; }
.fms-root.fms-compact { max-width:none; gap:10px; font-size:12px; }
.fms-head { display:flex; flex-direction:column; gap:3px; }
.fms-title { font-size:20px; font-weight:600; letter-spacing:-0.01em; }
.fms-compact .fms-title { font-size:15px; }
.fms-sub { font-size:12px; opacity:0.68; }
.fms-card { display:flex; flex-direction:column; gap:8px; padding:12px 14px; border-radius:12px; border:1px solid rgba(127,127,127,0.28); background:rgba(127,127,127,0.06); }
.fms-compact .fms-card { padding:10px 11px; border-radius:10px; }
.fms-card-title { font-size:14px; font-weight:600; }
.fms-muted { font-size:12px; opacity:0.68; }
.fms-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.fms-btn { font:inherit; font-size:12px; padding:5px 11px; border-radius:8px; border:1px solid rgba(127,127,127,0.32); background:rgba(127,127,127,0.12); color:inherit; cursor:pointer; white-space:nowrap; }
.fms-btn:hover { background:rgba(127,127,127,0.2); }
.fms-btn.fms-primary { border-color:var(--folium-accent, #8b5cf6); background:color-mix(in srgb, var(--folium-accent, #8b5cf6) 22%, transparent); }
.fms-btn:disabled { opacity:0.45; cursor:default; }
.fms-scroll { overflow-x:auto; border:1px solid rgba(127,127,127,0.2); border-radius:8px; }
.fms-table { width:100%; border-collapse:collapse; font-size:12px; }
.fms-table th, .fms-table td { text-align:left; padding:5px 7px; border-bottom:1px solid rgba(127,127,127,0.16); vertical-align:top; }
.fms-table tr:last-child td { border-bottom:none; }
.fms-table th { font-weight:600; opacity:0.7; font-size:11px; white-space:nowrap; }
.fms-code { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:11px; opacity:0.62; word-break:break-all; }
.fms-ok { color:#22c55e; } .fms-warn { color:#f59e0b; } .fms-err { color:#ef4444; } .fms-info { color:#60a5fa; } .fms-muted-cell { opacity:0.68; }
`;

// ---------------------------------------------------------------- 页面挂载

/**
 * 把「模组同步」页面挂到给定容器（首页整页 / 设置区块 / JES 附加组件栏共用），返回清理函数。
 * @param {Element} container
 * @param {{ variant?: 'page'|'tab'|'section', settings?: object, rpc?: Function, toast?: Function }} [options]
 */
export const mountSyncPage = (container, { variant = 'page', settings = null, rpc: rpcOption = null, toast: toastOption = null } = {}) => {
  const compact = variant === 'tab';
  const t = createTranslator(currentLocale());
  const rpc = typeof rpcOption === 'function' ? rpcOption : (name, payload) => Promise.resolve({ ok: false, error: `no-rpc:${name}` });
  const toast = typeof toastOption === 'function' ? toastOption : () => {};
  const root = el('div', {
    display: 'flex',
    flexDirection: 'column',
    gap: compact ? '10px' : '14px',
    width: '100%',
    maxWidth: compact ? 'none' : '860px',
    margin: '0 auto',
    boxSizing: 'border-box',
    fontFamily: 'var(--folium-font, inherit)',
    fontSize: compact ? '12px' : '13px',
    lineHeight: '1.55',
  });
  root.className = compact ? 'fms-root fms-compact' : 'fms-root';
  const styleNode = document.createElement('style');
  styleNode.textContent = CSS_TEXT;
  root.append(styleNode);

  let busy = false;
  let completed = false;
  let loadingPlan = false;
  let loadToken = 0;
  let pendingDocument = null;
  let catalogState = null;
  let planItems = [];
  const statusCells = new Map();

  const readAutoEnable = () => {
    if (!settings || typeof settings.get !== 'function') return true;
    try {
      const values = settings.get();
      return !values || values.autoEnable !== false;
    } catch {
      return true;
    }
  };

  // ---- 头部
  root.append(el('div', { display: 'flex', flexDirection: 'column', gap: '3px' },
    el('div', { fontSize: compact ? '15px' : '20px', fontWeight: '600', letterSpacing: '-0.01em' }, t('title')),
    el('div', { fontSize: '12px', opacity: '0.68' }, t('subtitle'))));

  // ---- 导出卡
  const exportCard = el('div', { display: 'flex', flexDirection: 'column', gap: '8px', padding: compact ? '10px 11px' : '12px 14px', borderRadius: compact ? '10px' : '12px', border: '1px solid rgba(127,127,127,0.28)', background: 'rgba(127,127,127,0.06)' });
  exportCard.className = 'fms-card';
  const exportSummary = el('div', { fontSize: '12px', opacity: '0.68' }, '…');
  const exportButton = button(t('export.button'), true);
  const copyButton = button(t('export.copy'));
  exportCard.append(
    el('div', { fontSize: '14px', fontWeight: '600' }, t('export.title')),
    exportSummary,
    el('div', { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }, exportButton, copyButton),
  );

  // ---- 导入卡
  const importCard = el('div', { display: 'flex', flexDirection: 'column', gap: '8px', padding: compact ? '10px 11px' : '12px 14px', borderRadius: compact ? '10px' : '12px', border: '1px solid rgba(127,127,127,0.28)', background: 'rgba(127,127,127,0.06)' });
  importCard.className = 'fms-card';
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = '.json,application/json';
  fileInput.style.display = 'none';
  const chooseButton = button(t('import.choose'));
  const fileMeta = el('div', { fontSize: '12px', opacity: '0.7' }, '');
  const fileError = el('div', { fontSize: '12px' }, '');
  const catalogBox = el('div', { display: 'flex', flexDirection: 'column', gap: '6px' });
  const planHost = el('div', { display: 'flex', flexDirection: 'column', gap: '8px' });
  const bridgeNote = el('div', { fontSize: '12px', display: 'none' }, t('import.noBridge'));
  bridgeNote.className = 'fms-warn';
  const tableHost = el('div', { overflowX: 'auto' });
  tableHost.className = 'fms-scroll';
  const startButton = button(t('import.start', { count: 0 }), true);
  startButton.disabled = true;
  const summaryEl = el('div', { fontSize: '12px', opacity: '0.82', whiteSpace: 'pre-wrap' }, '');
  const confirmHint = el('div', { fontSize: '12px', opacity: '0.62' }, t('import.confirmHint'));
  planHost.append(bridgeNote, tableHost, el('div', { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }, startButton), summaryEl, confirmHint);
  importCard.append(
    el('div', { fontSize: '14px', fontWeight: '600' }, t('import.title')),
    el('div', { fontSize: '12px', opacity: '0.68' }, t('import.hint')),
    el('div', { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }, chooseButton, fileMeta, fileInput),
    fileError,
    catalogBox,
    planHost,
  );
  root.append(exportCard, importCard);

  const syncButtons = () => {
    exportButton.disabled = busy;
    copyButton.disabled = busy;
    chooseButton.disabled = busy;
    const actionable = planItems.filter((item) => item.action === 'install' || item.action === 'update').length;
    startButton.disabled = busy || completed || loadingPlan || !catalogState || !pendingDocument || actionable === 0;
    startButton.textContent = actionable > 0 ? t('import.start', { count: actionable }) : t('import.nothing');
  };

  // ---- 导出
  const gatherEntries = async () => {
    const installedRes = await rpc('sync.installed');
    if (!installedRes || installedRes.ok !== true) throw new Error((installedRes && installedRes.error) || 'installed-unavailable');
    const hostMods = await readHostMods();
    const hostById = new Map(hostMods.map((item) => [item && item.id, item]));
    const installed = Array.isArray(installedRes.mods) ? installedRes.mods : [];
    return {
      installed,
      entries: installed.map((item) => ({ id: item.id, version: item.version, enabled: Boolean(hostById.get(item.id) && hostById.get(item.id).enabled) })),
    };
  };

  const refreshExportSummary = async () => {
    try {
      const res = await rpc('sync.installed');
      const count = res && res.ok && Array.isArray(res.mods) ? res.mods.length : 0;
      setText(exportSummary, count > 0 ? t('export.summary', { count }) : t('export.empty'));
    } catch (error) {
      setText(exportSummary, t('export.failed', { error: describeError(String(error?.message || error), t) }));
    }
  };

  exportButton.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    syncButtons();
    try {
      const { entries } = await gatherEntries();
      const text = serializeModList(entries);
      downloadText(root, text, t('export.fileName', { stamp: stampOf(new Date()) }));
      toast(t('export.done', { count: entries.length }), 'success');
    } catch (error) {
      toast(t('export.failed', { error: describeError(String(error?.message || error), t) }), 'error');
    } finally {
      busy = false;
      syncButtons();
    }
  });

  copyButton.addEventListener('click', async () => {
    if (busy) return;
    try {
      const { entries } = await gatherEntries();
      const ok = await copyTextToClipboard(serializeModList(entries));
      toast(ok ? t('export.copied') : t('export.copyFailed'), ok ? 'success' : 'error');
    } catch (error) {
      toast(t('export.failed', { error: describeError(String(error?.message || error), t) }), 'error');
    }
  });

  // ---- 导入：文件 → 计划 → 执行
  const actionLabel = (item) => {
    switch (item.action) {
      case 'install': return t('import.action.install');
      case 'update': return t('import.action.update');
      case 'uptodate': return t('import.action.uptodate');
      case 'newer': return t('import.action.newer');
      default: return t('import.action.notFound');
    }
  };

  const updateStatus = (item, patch) => {
    const cell = statusCells.get(item.id);
    if (!cell) return;
    const text = t(patch.statusKey, patch.params || {});
    setText(cell, text);
    const tone = patch.tone || 'muted';
    cell.className = tone === 'ok' ? 'fms-ok' : tone === 'warn' ? 'fms-warn' : tone === 'err' ? 'fms-err' : tone === 'info' ? 'fms-info' : 'fms-muted-cell';
  };

  const renderPlan = () => {
    clearNode(tableHost);
    statusCells.clear();
    if (!planItems.length) return;
    const table = el('table');
    table.className = 'fms-table';
    const headRow = el('tr');
    [t('import.colMod'), t('import.colList'), t('import.colTarget'), t('import.colAction'), t('import.colStatus')].forEach((label) => {
      headRow.append(el('th', null, label));
    });
    const thead = el('thead', null, headRow);
    const tbody = el('tbody');
    const actionable = planItems.filter((item) => item.action === 'install' || item.action === 'update').length;
    planItems.forEach((item) => {
      const nameCell = el('td', null,
        el('div', { fontWeight: '600' }, item.name || item.id),
        el('div', { fontSize: '11px', opacity: '0.62', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', wordBreak: 'break-all' }, item.id));
      const actionCell = el('td', null, actionLabel(item));
      if (item.action === 'install' || item.action === 'update') {
        if (item.listVersion && item.targetVersion && item.listVersion !== item.targetVersion) {
          actionCell.append(el('div', { fontSize: '11px', opacity: '0.62' }, t('import.versionNote', { list: item.listVersion, target: item.targetVersion })));
        }
      }
      const statusCell = el('td', null, '');
      statusCells.set(item.id, statusCell);
      tbody.append(el('tr', null,
        nameCell,
        el('td', null, item.listVersion || '—'),
        el('td', null, item.targetVersion || '—'),
        actionCell,
        statusCell));
      if (item.action === 'not-found') updateStatus(item, { statusKey: 'status.notFound', tone: 'muted' });
      else if (item.action === 'newer') updateStatus(item, { statusKey: 'status.newer', tone: 'muted' });
      else updateStatus(item, { statusKey: 'status.pending', tone: 'muted' });
    });
    table.append(thead, tbody);
    tableHost.append(table);
    bridgeNote.style.display = readBridge() ? 'none' : '';
    summaryEl.textContent = actionable ? '' : (planItems.length ? t('import.nothing') : '');
    syncButtons();
  };

  const showFileState = (metaText, errorText = '') => {
    setText(fileMeta, metaText);
    setText(fileError, errorText);
    fileError.className = errorText ? 'fms-err' : '';
  };

  const resetPlanState = () => {
    loadToken += 1;
    loadingPlan = false;
    pendingDocument = null;
    clearNode(tableHost);
    clearNode(catalogBox);
    bridgeNote.style.display = 'none';
    statusCells.clear();
    planItems = [];
    catalogState = null;
    completed = false;
    setText(summaryEl, '');
    syncButtons();
  };

  const loadPlan = async (documentForPlan = pendingDocument) => {
    if (!documentForPlan) return;
    const token = ++loadToken;
    loadingPlan = true;
    clearNode(catalogBox);
    clearNode(tableHost);
    statusCells.clear();
    planItems = [];
    completed = false;
    catalogState = null;
    setText(summaryEl, '');
    syncButtons();
    const reading = el('div', { fontSize: '12px', opacity: '0.68' }, t('import.reading'));
    catalogBox.append(reading);
    const showLoadError = (text) => {
      clearNode(catalogBox);
      const errEl = el('div', { fontSize: '12px' }, text);
      errEl.className = 'fms-err';
      const retry = button(t('import.retry'));
      retry.addEventListener('click', () => {
        if (!busy && !loadingPlan) void loadPlan(documentForPlan);
      });
      catalogBox.append(el('div', { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }, errEl, retry));
      loadingPlan = false;
      syncButtons();
    };
    let catalogRes;
    try {
      catalogRes = await rpc('sync.catalog', { force: false });
    } catch (error) {
      catalogRes = { ok: false, error: String(error?.message || error) };
    }
    if (token !== loadToken) return;
    if (!catalogRes || catalogRes.ok !== true) {
      showLoadError(t('import.catalogError', { error: describeError(catalogRes && catalogRes.error, t) }));
      return;
    }
    let installedRes;
    try {
      installedRes = await rpc('sync.installed');
    } catch (error) {
      installedRes = { ok: false, error: String(error?.message || error) };
    }
    if (token !== loadToken) return;
    if (!installedRes || installedRes.ok !== true) {
      showLoadError(t('import.installedError', { error: describeError(installedRes && installedRes.error, t) }));
      return;
    }
    const hostMods = await readHostMods();
    if (token !== loadToken) return;
    catalogState = catalogRes;
    loadingPlan = false;
    clearNode(catalogBox);
    if (catalogRes.stale) {
      catalogBox.append(el('div', { fontSize: '12px', opacity: '0.78' }, t('import.catalogStale')));
    }
    planItems = planImport({
      entries: documentForPlan.mods,
      catalog: catalogRes.mods || [],
      installed: installedRes.mods || [],
      hostMods,
    });
    renderPlan();
    showFileState(t('import.meta', {
      exportedAt: documentForPlan.exportedAt ? String(documentForPlan.exportedAt) : t('import.metaUnknown'),
      count: documentForPlan.mods.length,
    }));
  };

  fileInput.addEventListener('change', async () => {
    if (busy) return;
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      if (typeof file.size === 'number' && file.size > MOD_LIST_MAX_BYTES) {
        resetPlanState();
        showFileState('', describeError('modlist-too-large', t));
        return;
      }
      const text = await file.text();
      const parsed = parseModList(text);
      if (!parsed.ok) {
        resetPlanState();
        showFileState('', describeError(parsed.error, t));
        return;
      }
      pendingDocument = parsed.document;
      showFileState(t('import.meta', {
        exportedAt: parsed.document.exportedAt ? String(parsed.document.exportedAt) : t('import.metaUnknown'),
        count: parsed.document.mods.length,
      }), '');
      await loadPlan(parsed.document);
    } catch (error) {
      resetPlanState();
      showFileState('', describeError(String(error?.message || error), t));
    } finally {
      try {
        fileInput.value = '';
      } catch {
        // 忽略
      }
    }
  });

  chooseButton.addEventListener('click', () => {
    if (!busy) fileInput.click();
  });

  startButton.addEventListener('click', async () => {
    if (busy || loadingPlan || !catalogState || !pendingDocument) return;
    busy = true;
    completed = false;
    syncButtons();
    setText(summaryEl, t('import.running'));
    const runPlan = planItems.map((item) => ({ ...item }));
    let result;
    try {
      result = await executeImportPlan({
        plan: runPlan,
        catalogMods: catalogState.mods || [],
        rpc,
        bridge: readBridge(),
        autoEnable: readAutoEnable(),
        t,
        onUpdate: (item, patch) => updateStatus(item, patch),
      });
    } catch (error) {
      result = { results: [], summary: { installed: 0, updated: 0, enabled: 0, uptodate: 0, skipped: 0, failed: planItems.length } };
      setText(summaryEl, t('status.failed', { error: describeError(String(error?.message || error), t) }));
      toast(String(error?.message || error), 'error');
    }
    if (result) {
      const summary = result.summary;
      setText(summaryEl, t('import.finished', summary));
      toast(t('import.finishedToast', summary), summary.failed > 0 ? 'error' : 'success');
      planItems = runPlan;
      completed = true;
    }
    busy = false;
    syncButtons();
    void refreshExportSummary();
  });

  // 挂载
  container.append(root);
  void refreshExportSummary();
  syncButtons();

  return () => {
    root.remove();
  };
};

// ---------------------------------------------------------------- 入口

export default function activate(folium) {
  if (!folium || !folium.env || folium.env.context !== 'main') return undefined;
  const log = folium.log;
  const t = createTranslator(currentLocale());
  const rpc = (name, payload) => folium.rpc.call(name, payload);

  let homeTabRegistered = false;
  let section = null;

  // 页面里需要 folium 的 toast / rpc：按次注入（同一次挂载一份，不留模块级共享状态）。
  const pageOptions = (variant) => ({
    variant,
    settings: section && section.settings,
    rpc: (name, payload) => rpc(name, payload),
    toast: (message, type = 'info') => {
      try {
        folium.ui.toast(message, { type, durationMs: 2400 });
      } catch {
        // 提示失败不影响功能
      }
    },
  });
  const mountWithHooks = (container, variant) => mountSyncPage(container, pageOptions(variant));

  // 设置区块（模组窗口里这个模组的「设置」；旧宿主里是展开的模组行）。页面本身也复用在这。
  try {
    section = folium.registries.settingsSections.register({
      id: 'prefs',
      label: { 'zh-CN': '模组同步', en: 'Mod Sync' },
      description: {
        'zh-CN': '导出/导入模组列表 JSON；导入后从官方模组市场下载并交给宿主安装（启用逐个走宿主原生确认）。',
        en: 'Export/import the mod list as JSON; imports download from the official mod market and hand off to the host installer (each enable goes through the host confirmation).',
      },
      settings: [{
        key: 'autoEnable',
        type: 'boolean',
        group: { 'zh-CN': '模组同步', en: 'Mod Sync' },
        label: { 'zh-CN': '导入后按列表启用模组', en: 'Enable mods after import' },
        description: {
          'zh-CN': '开启时，列表里 enabled=true 的模组在安装/更新后会调用宿主启用（每个都会弹原生确认窗，可取消）。关闭则只下载安装。',
          en: 'When on, mods with enabled=true are enabled via the host after install/update (each shows a native confirmation dialog you can cancel). Off: only download and install.',
        },
        defaultValue: true,
      }],
      settingsPanel: (container) => mountWithHooks(container, 'section'),
    });
  } catch (error) {
    log.warn('mod-sync: settings section unavailable', error);
  }

  // 首页整页「模组同步」
  try {
    folium.registries.homeTabs.register({
      id: 'mod-sync',
      label: { 'zh-CN': '模组同步', en: 'Mod Sync' },
      order: 910,
      mount: (container) => mountWithHooks(container, 'page'),
    });
    homeTabRegistered = true;
  } catch (error) {
    log.warn('mod-sync: home tab unavailable', error);
  }

  // 命令面板
  try {
    folium.registries.commands.register({
      id: 'open-mod-sync',
      label: { 'zh-CN': t('command.open'), en: 'Open Mod Sync' },
      description: { 'zh-CN': t('command.openDesc'), en: t('command.openDesc') },
      keywords: ['mod', 'sync', 'export', 'import', 'json', '模组', '同步', '导出', '导入'],
      run: () => {
        if (homeTabRegistered) {
          try {
            folium.ui.openHomeTab('mod-sync');
          } catch (error) {
            log.warn('mod-sync: could not open home tab', error);
          }
        }
        return { message: t('title') };
      },
    });
    folium.registries.commands.register({
      id: 'export-mod-list',
      label: { 'zh-CN': t('command.export'), en: 'Export mod list JSON' },
      description: { 'zh-CN': t('command.exportDesc'), en: t('command.exportDesc') },
      keywords: ['mod', 'sync', 'export', 'json', '模组', '同步', '导出', '列表'],
      run: async () => {
        try {
          const installedRes = await rpc('sync.installed');
          if (!installedRes || installedRes.ok !== true) throw new Error((installedRes && installedRes.error) || 'installed-unavailable');
          const hostMods = await readHostMods();
          const hostById = new Map(hostMods.map((item) => [item && item.id, item]));
          const installed = Array.isArray(installedRes.mods) ? installedRes.mods : [];
          const entries = installed.map((item) => ({ id: item.id, version: item.version, enabled: Boolean(hostById.get(item.id) && hostById.get(item.id).enabled) }));
          downloadText(document.body || document.documentElement, serializeModList(entries), t('export.fileName', { stamp: stampOf(new Date()) }));
          return { message: t('export.done', { count: entries.length }) };
        } catch (error) {
          return { message: t('export.failed', { error: describeError(String(error?.message || error), t) }) };
        }
      },
    });
  } catch (error) {
    log.warn('mod-sync: commands could not be registered', error);
  }

  // 装了 JES 1.10+ 时也挂到 JES 设置里（同一张页面；JES 会把它当独立一栏）。
  let jesAddon = null;
  try {
    jesAddon = getJesAddonRegistry().register({
      id: 'mod-sync',
      label: { 'zh-CN': '模组同步', en: 'Mod Sync' },
      order: 20,
      mount: (container, ctx) => mountWithHooks(container, ctx && ctx.variant ? ctx.variant : 'page'),
    });
  } catch (error) {
    log.warn('mod-sync: JES addon registration failed', error);
  }

  return () => {
    try {
      if (jesAddon && typeof jesAddon.dispose === 'function') jesAddon.dispose();
    } catch {
      // 忽略
    }
  };
}
