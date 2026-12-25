//cache cleaner: only regenerable data. cookies, local storage, indexeddb and config are never touched
const fs = require('fs')
const path = require('path')

const DIRS = [
    'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
    'GraphiteDawnCache', 'GrShaderCache', 'ShaderCache',
    path.join('Service Worker', 'CacheStorage'), path.join('Service Worker', 'ScriptCache')
]

function dirSize(dir) {
    let total = 0;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return 0; }
    for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) total += dirSize(full)
        else try { total += fs.statSync(full).size } catch {}
    }
    return total;
}

const size = (root) => DIRS.reduce((n, d) => n + dirSize(path.join(root, d)), 0)

//only safe before the browser session starts, while nothing has these files open
function cleanFiles(root) {
    const before = size(root)
    for (const d of DIRS) {
        try { fs.rmSync(path.join(root, d), { recursive: true, force: true }) } catch {}
    }
    return Math.max(0, before - size(root));
}

//while running, ask chromium to clear its own caches
async function cleanLive(session, root) {
    const before = size(root)
    await session.clearCache()
    await session.clearCodeCaches({})
    await session.clearStorageData({ storages: [ 'shadercache', 'cachestorage' ] })
    return Math.max(0, before - size(root));
}

module.exports = { size, cleanFiles, cleanLive }
