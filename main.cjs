// mods/mod-sync/main.cjs
// 模组同步的 Node 端（主进程）：拉官方模组市场目录、下载 zip 并校验、只读扫描已装模组。
//
// 为什么这些放在 main：渲染端拿不到任意磁盘路径，而「拉 catalog → 下载到本模组缓存 → 校验 SHA-256」
// 需要落盘。安装与启用不在这里做：zip 校验通过后由渲染端把本地路径交给宿主自己的安装器
// （window.electron.mods.installModFromZip），启用再走宿主的 setModEnabled（原生确认窗）。
// 本文件不写 userData/mods、不删任何模组、不碰 mod-system.json；只写 api.storage.paths.cache。

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CATALOG_ORIGIN = 'https://folium-compound.cielaniska.top';
const CATALOG_URL = `${CATALOG_ORIGIN}/catalog.json`;
const CATALOG_FORMAT = 'folium-market-catalog';

/** 与宿主 0.7.x 安装器上限一致：超过 64MB 的包宿主也不会收，提前拒掉省一次下载。 */
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;
const DOWNLOAD_TIMEOUT_MS = 120000;
/** 官方 catalog 的 Cache-Control 是 300 秒；本地缓存稍长一点，避免每次打网。 */
const LOCAL_TTL_MS = 10 * 60 * 1000;
const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** 读目录失败时自动再试一次（网络抖动）；被主动中止（超时 / 停用）不重试。 */
const fetchWithRetry = async (fetchImpl, url, init, attempts = 2) => {
    let lastError = null;
    for (let index = 0; index < attempts; index += 1) {
        try {
            return await fetchImpl(url, init);
        } catch (error) {
            lastError = error;
            if (init && init.signal && init.signal.aborted) break;
            if (index < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 2000));
        }
    }
    throw lastError;
};

const readJson = (file) => {
    try {
        const text = fs.readFileSync(file, 'utf8');
        return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch {
        return null;
    }
};

const writeJson = (file, value) => {
    const temp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
        fs.writeFileSync(temp, JSON.stringify(value), 'utf8');
        fs.renameSync(temp, file);
    } catch (error) {
        try {
            fs.rmSync(temp, { force: true });
        } catch {
            // 清理失败不覆盖原始错误
        }
        throw error;
    }
};

/** 提前结束响应时把没读完的 body 取消掉，免得连接一直占着。 */
const cancelResponseBody = (response) => {
    try {
        const body = response && response.body;
        if (!body || typeof body.cancel !== 'function') return;
        const pending = body.cancel();
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
        // 取消失败无所谓
    }
};

/** 读取响应体并限制最大字节数；真实 fetch 的 body 走流式读取，超限立即取消。 */
const readBodyLimited = async (response, maxBytes, tooLargeCode) => {
    const body = response && response.body;
    if (body && typeof body.getReader === 'function') {
        const reader = body.getReader();
        const chunks = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
                total += bytes.byteLength;
                if (total > maxBytes) {
                    try {
                        await reader.cancel();
                    } catch {
                        // 已经在失败路径上
                    }
                    const error = new Error(tooLargeCode);
                    error.code = tooLargeCode;
                    throw error;
                }
                chunks.push(bytes);
            }
        } finally {
            try {
                reader.releaseLock();
            } catch {
                // 已经释放
            }
        }
        const buffer = Buffer.alloc(total);
        let offset = 0;
        chunks.forEach((chunk) => {
            Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).copy(buffer, offset);
            offset += chunk.byteLength;
        });
        return buffer;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
        const error = new Error(tooLargeCode);
        error.code = tooLargeCode;
        throw error;
    }
    return buffer;
};

/*
 * 只认官方站 `/downloads/` 下的包，且必须是同一个源：catalog 被篡改也换不成别的上游。
 */
const resolveDownloadUrl = (raw) => {
    if (typeof raw !== 'string' || raw.length === 0) return null;
    let url;
    try {
        url = new URL(raw, CATALOG_ORIGIN);
    } catch {
        return null;
    }
    if (url.origin !== CATALOG_ORIGIN || !url.pathname.startsWith('/downloads/')) return null;
    if (url.username || url.password) return null;
    return url.toString();
};

/** 封面图同样只允许官方站 `/previews/`（比 mod-market 更严一点）。 */
const resolvePreviewUrl = (raw) => {
    if (typeof raw !== 'string' || raw.length === 0) return null;
    let url;
    try {
        url = new URL(raw, CATALOG_ORIGIN);
    } catch {
        return null;
    }
    if (url.origin !== CATALOG_ORIGIN || !url.pathname.startsWith('/previews/')) return null;
    if (url.username || url.password) return null;
    return url.toString();
};

/**
 * 把 catalog 里的一条模组规范化。任何必需字段缺失/非法就整条丢弃（与宿主 catalog 客户端同一口径）：
 * id 符合宿主规则、version 是 X.Y.Z、download.url 同源且在 /downloads/ 下、download.sha256 是 64 位十六进制。
 */
const normalizeEntry = (entry) => {
    if (!isObject(entry) || !MOD_ID_PATTERN.test(String(entry.id ?? ''))) return null;
    const version = String(entry.version ?? '');
    if (!VERSION_PATTERN.test(version)) return null;
    const download = isObject(entry.download) ? entry.download : null;
    if (!download) return null;
    const url = resolveDownloadUrl(download.url);
    if (!url) return null;
    const sha256 = String(download.sha256 ?? '').toLowerCase();
    if (!SHA256_HEX_PATTERN.test(sha256)) return null;
    const preview = isObject(entry.preview) ? entry.preview : null;
    const previewUrl = preview ? resolvePreviewUrl(preview.url) : null;
    return {
        id: String(entry.id),
        name: String(entry.name ?? entry.id).slice(0, 120),
        version,
        author: entry.author ? String(entry.author).slice(0, 120) : '',
        description: String(entry.description ?? '').slice(0, 2000),
        origin: entry.origin === 'official' ? 'official' : 'community',
        channel: entry.channel === 'beta' ? 'beta' : 'release',
        permissions: Array.isArray(entry.permissions) ? entry.permissions.filter((id) => typeof id === 'string') : [],
        depends: Array.isArray(entry.depends) ? entry.depends.filter((id) => typeof id === 'string') : [],
        folia: entry.folia ? String(entry.folia) : null,
        download: { url, size: Number(download.size) || 0, sha256 },
        preview: previewUrl ? { url: previewUrl } : null,
    };
};

/** 顶层 catalog：format 必须匹配、mods 必须是数组；按 id 去重（先出现的为准）。 */
const normalizeCatalog = (raw) => {
    if (!isObject(raw) || raw.format !== CATALOG_FORMAT || !Array.isArray(raw.mods)) return null;
    const seen = new Set();
    const mods = [];
    raw.mods.forEach((item) => {
        const entry = normalizeEntry(item);
        if (!entry || seen.has(entry.id)) return;
        seen.add(entry.id);
        mods.push(entry);
    });
    return {
        format: CATALOG_FORMAT,
        version: Number(raw.version) || 0,
        commit: raw.commit ? String(raw.commit) : '',
        mods,
    };
};

const sha256Of = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

function activate(api) {
    // 缓存目录来自 api.storage.paths.cache（需要 filesystem.data）：.../mods-cache/<模组 id>。
    // 由它反推 userData 再拼出 userData/mods（与 mod-market 同一条约定），用来只读扫描已装模组。
    let cacheDir = null;
    let userModsDir = null;
    /** 进行中的请求：模组停用时一起 abort，免得关掉后还在写缓存。 */
    const inflight = new Set();

    const ensureDirs = () => {
        if (!cacheDir) {
            cacheDir = api.storage && api.storage.paths && api.storage.paths.cache;
            if (!cacheDir) throw new Error('storage-paths-unavailable');
            const userDataDir = path.dirname(path.dirname(cacheDir));
            userModsDir = path.join(userDataDir, 'mods');
        }
        return cacheDir;
    };

    const track = (controller) => {
        inflight.add(controller);
        return () => inflight.delete(controller);
    };

    /* ---------------------------------------------------------------- catalog */

    const catalogCacheFile = () => path.join(ensureDirs(), 'catalog.json');

    const readCachedCatalog = () => {
        const cached = readJson(catalogCacheFile());
        if (!isObject(cached) || cached.origin !== CATALOG_ORIGIN) return null;
        const catalog = normalizeCatalog(cached.catalog);
        if (!catalog) return null;
        return {
            catalog,
            etag: typeof cached.etag === 'string' ? cached.etag : '',
            fetchedAt: Number(cached.fetchedAt) || 0,
        };
    };

    const shapeCatalog = (catalog, extra) => ({
        ok: true,
        version: catalog.version,
        commit: catalog.commit,
        mods: catalog.mods,
        ...extra,
    });

    const fetchCatalog = async ({ force } = {}) => {
        const cached = readCachedCatalog();
        const fresh = cached && !force && Date.now() - cached.fetchedAt < LOCAL_TTL_MS;
        if (fresh) {
            return shapeCatalog(cached.catalog, { source: 'cache', stale: false, fetchedAt: cached.fetchedAt, etag: cached.etag });
        }

        const controller = new AbortController();
        const untrack = track(controller);
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        try {
            const headers = { accept: 'application/json' };
            if (cached && cached.etag) headers['if-none-match'] = cached.etag;
            const fetchImpl = fetch;
            const response = await fetchWithRetry(fetchImpl, CATALOG_URL, {
                headers,
                signal: controller.signal,
                cache: 'no-store',
                // 目录也只认同源直出：除了 304 协商，3xx 一律拒绝（不跟到别的主机）。
                redirect: 'manual',
            });

            if (response.status === 304 && cached) {
                cancelResponseBody(response);
                const fetchedAt = Date.now();
                writeJson(catalogCacheFile(), { origin: CATALOG_ORIGIN, catalog: cached.catalog, etag: cached.etag, fetchedAt });
                return shapeCatalog(cached.catalog, { source: 'cache', stale: false, fetchedAt, etag: cached.etag });
            }
            if (response.status >= 300 && response.status < 400) {
                cancelResponseBody(response);
                throw new Error('catalog-redirect-blocked');
            }
            if (!response.ok) {
                cancelResponseBody(response);
                throw new Error(`catalog-http:${response.status}`);
            }

            const text = (await readBodyLimited(response, 8 * 1024 * 1024, 'catalog-too-large')).toString('utf8');
            let parsed;
            try {
                parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
            } catch {
                throw new Error('catalog-not-json');
            }
            const catalog = normalizeCatalog(parsed);
            if (!catalog) throw new Error('catalog-unexpected-format');

            const etag = response.headers.get('etag') || '';
            const fetchedAt = Date.now();
            writeJson(catalogCacheFile(), { origin: CATALOG_ORIGIN, catalog, etag, fetchedAt });
            return shapeCatalog(catalog, { source: 'network', stale: false, fetchedAt, etag });
        } catch (error) {
            const code = controller.signal.aborted ? 'catalog-timeout' : String(error && error.message ? error.message : error);
            api.log.warn(`拉取官方模组目录失败：${code}`);
            if (cached) {
                // 断网时先给旧目录，让导入计划还能算；界面会标明「可能是缓存」。
                return shapeCatalog(cached.catalog, {
                    source: 'cache',
                    stale: true,
                    fetchedAt: cached.fetchedAt,
                    etag: cached.etag,
                    error: code,
                });
            }
            return { ok: false, error: code, mods: [] };
        } finally {
            clearTimeout(timer);
            untrack();
        }
    };

    /* -------------------------------------------------------------- installed */

    /** 一个目录里可能多套一层（手动解压的常见形态），与宿主发现规则一致。 */
    const resolveModRoot = (dir) => {
        if (fs.existsSync(path.join(dir, 'mod.json'))) return dir;
        let children = [];
        try {
            children = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return dir;
        }
        const candidates = children
            .filter((child) => child.isDirectory() && !child.name.startsWith('.'))
            .map((child) => path.join(dir, child.name))
            .filter((child) => fs.existsSync(path.join(child, 'mod.json')));
        return candidates.length === 1 ? candidates[0] : dir;
    };

    /** 只读扫描 userData/mods 下的用户安装模组（不含内置 resources/mods、仓库 mods/ 开发版）。 */
    const readInstalled = () => {
        ensureDirs();
        let entries = [];
        try {
            entries = fs.readdirSync(userModsDir, { withFileTypes: true });
        } catch (error) {
            // 目录还不存在 = 没装过用户模组；其它读取错误不能当成空列表，否则会把已装模组重新规划成「安装」。
            if (error && error.code === 'ENOENT') return { ok: true, mods: [] };
            api.log.warn(`扫描已安装模组失败：${error && (error.code || error.message) ? (error.code || error.message) : String(error)}`);
            return { ok: false, error: 'installed-unavailable' };
        }
        const mods = [];
        entries
            .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
            .forEach((entry) => {
                const root = resolveModRoot(path.join(userModsDir, entry.name));
                const manifest = readJson(path.join(root, 'mod.json'));
                if (!isObject(manifest) || !MOD_ID_PATTERN.test(String(manifest.id ?? ''))) return;
                mods.push({
                    id: String(manifest.id),
                    version: String(manifest.version ?? ''),
                    name: String(manifest.name ?? manifest.id),
                    folder: entry.name,
                });
            });
        mods.sort((left, right) => left.id.localeCompare(right.id));
        return { ok: true, mods };
    };

    /* --------------------------------------------------------------- download */

    const packagePath = (id, version) => {
        const safeVersion = String(version).replace(/[^0-9A-Za-z.+_-]/g, '_').slice(0, 32) || '0';
        return path.join(ensureDirs(), 'packages', `${id}-${safeVersion}.zip`);
    };

    /**
     * 下载一个模组包到本模组缓存目录并核对 catalog 声明的 SHA-256。
     * 返回绝对路径，渲染端再把这个路径交给宿主安装器。校验不过的 buffer 不会写盘。
     */
    const downloadPackage = async ({ id, url, sha256, version } = {}) => {
        if (!MOD_ID_PATTERN.test(String(id ?? ''))) return { ok: false, error: 'download-bad-id' };
        const target = resolveDownloadUrl(url);
        if (!target) return { ok: false, error: 'download-bad-url' };
        const expected = String(sha256 ?? '').toLowerCase();
        if (!SHA256_HEX_PATTERN.test(expected)) return { ok: false, error: 'download-no-checksum' };

        const file = packagePath(id, version);
        // 同一个包重复同步时不必再下一次（按哈希确认缓存里那份没坏）。
        try {
            const existing = fs.readFileSync(file);
            if (existing.length <= MAX_ARCHIVE_BYTES && sha256Of(existing) === expected) {
                return { ok: true, path: file, size: existing.length, cached: true };
            }
        } catch {
            // 没命中缓存
        }

        const controller = new AbortController();
        const untrack = track(controller);
        const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
        try {
            const fetchImpl = fetch;
            const response = await fetchImpl(target, {
                headers: { accept: 'application/zip,application/octet-stream' },
                signal: controller.signal,
                // 不跟随任何跳转：下载只接受官方站同源 /downloads/ 直接返回的文件。
                redirect: 'manual',
            });
            if (response.status >= 300 && response.status < 400) {
                cancelResponseBody(response);
                return { ok: false, error: 'download-redirect-blocked' };
            }
            if (!response.ok) {
                cancelResponseBody(response);
                return { ok: false, error: `download-http:${response.status}` };
            }
            const declared = Number(response.headers.get('content-length'));
            if (Number.isFinite(declared) && declared > MAX_ARCHIVE_BYTES) {
                cancelResponseBody(response);
                return { ok: false, error: 'download-too-large' };
            }
            const buffer = await readBodyLimited(response, MAX_ARCHIVE_BYTES, 'download-too-large');
            if (buffer.length === 0) return { ok: false, error: 'download-empty' };
            const actual = sha256Of(buffer);
            if (actual !== expected) {
                api.log.warn(`下载的模组包哈希不符：${id}（期望 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`);
                return { ok: false, error: 'download-checksum-mismatch' };
            }

            fs.mkdirSync(path.dirname(file), { recursive: true });
            // 先写 .part 再改名（随机后缀避免并发实例撞名）：中途失败不会留下一个看起来完整的 zip。
            const temp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.part`;
            try {
                fs.writeFileSync(temp, buffer);
                fs.renameSync(temp, file);
            } catch (error) {
                try {
                    fs.rmSync(temp, { force: true });
                } catch {
                    // 清理失败保留原始错误
                }
                throw error;
            }
            api.log.info(`已下载 ${id} v${version}（${buffer.length} 字节，SHA-256 已核对）`);
            return { ok: true, path: file, size: buffer.length, cached: false };
        } catch (error) {
            if (error && error.code === 'download-too-large') return { ok: false, error: 'download-too-large' };
            if (controller.signal.aborted) return { ok: false, error: 'download-timeout' };
            return { ok: false, error: `download-failed:${String(error && error.message ? error.message : error)}` };
        } finally {
            clearTimeout(timer);
            untrack();
        }
    };

    /** 安装成功后清掉缓存里的 zip（省地方）；路径必须在本模组 cache/packages 内。 */
    const dropPackage = ({ path: file } = {}) => {
        if (typeof file !== 'string' || !file.toLowerCase().endsWith('.zip')) {
            return { ok: false, error: 'download-bad-path' };
        }
        const root = path.join(ensureDirs(), 'packages');
        if (!path.resolve(file).startsWith(path.resolve(root) + path.sep)) {
            return { ok: false, error: 'download-outside-cache' };
        }
        try {
            fs.rmSync(file, { force: true });
            return { ok: true };
        } catch {
            return { ok: false, error: 'download-drop-failed' };
        }
    };

    const prunePackages = () => {
        let root = '';
        try {
            root = path.join(ensureDirs(), 'packages');
        } catch {
            return { ok: true, removed: 0 };
        }
        let entries = [];
        try {
            entries = fs.readdirSync(root, { withFileTypes: true });
        } catch {
            return { ok: true, removed: 0 };
        }
        const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
        let removed = 0;
        entries.forEach((entry) => {
            if (!entry.isFile()) return;
            const full = path.join(root, entry.name);
            try {
                if (fs.statSync(full).mtimeMs < cutoff) {
                    fs.rmSync(full, { force: true });
                    removed += 1;
                }
            } catch {
                // 清缓存是顺手的，失败就算了
            }
        });
        return { ok: true, removed };
    };

    /* ------------------------------------------------------------------- rpc */

    api.rpc.handle('sync.catalog', (options) => fetchCatalog({ force: options && options.force === true }));
    api.rpc.handle('sync.installed', () => readInstalled());
    api.rpc.handle('sync.download', (request) => downloadPackage(request || {}));
    api.rpc.handle('sync.dropPackage', (request) => dropPackage(request || {}));
    api.rpc.handle('sync.prune', () => prunePackages());

    if (typeof api.onDispose === 'function') {
        api.onDispose(() => {
            inflight.forEach((controller) => {
                try {
                    controller.abort();
                } catch {
                    // 已经结束
                }
            });
            inflight.clear();
        });
    }

    prunePackages();
    api.log.info('模组同步已就绪');
}

module.exports = activate;
module.exports.__test = {
    CATALOG_ORIGIN,
    CATALOG_URL,
    CATALOG_FORMAT,
    MAX_ARCHIVE_BYTES,
    resolveDownloadUrl,
    resolvePreviewUrl,
    normalizeEntry,
    normalizeCatalog,
};
