//everything this fork adds to the main process. upstream only calls early() and setup()
const electron = require('electron')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const configManager = require('../config')
const cache = require('./cache')
const { createMirror } = require('./mirror')
const { createPipe } = require('./pipe')

let sessionData;

//runs before the browser session exists
function early({ config, sessionDir }) {
    sessionData = sessionDir

    if (config.ytx_ssd_saver) {
        const add = (name, value) => electron.app.commandLine.appendSwitch(name, value)
        add('disk-cache-size', '1')
        add('media-cache-size', '1')
        for (const flag of [ 'disable-gpu-shader-disk-cache', 'disable-breakpad', 'no-pings', 'disable-domain-reliability' ]) add(flag)
    }

    const limit = config.ytx_cache_limit_mb
    if (limit > 0 && cache.size(sessionData) > limit * 1048576) {
        console.log(`[ytx] cache cleaned at start, freed ${cache.cleanFiles(sessionData)} bytes`)
    }
}

function setup({ getWindow }) {
    const { ipcMain, app, clipboard, session } = electron
    const userData = app.getPath('userData')
    const tokenFile = path.join(userData, 'ytx-pipe-token')
    const address = process.platform === 'win32' ? '\\\\.\\pipe\\vacuumtube' : path.join(userData, 'ytx.sock')

    const pending = new Map()
    let nextRequest = 0, wantEvents = false, mirrorMuted = false, throttleOff = false, mirrorError = '', viewerCount = 0, starting = null, pipe = null;

    const contents = () => {
        const win = getWindow()
        return win && !win.isDestroyed() ? win.webContents : null;
    }
    const toPage = (msg) => contents()?.send('ytx', msg)

    //minimized behaviour stays stock unless a viewer is actively receiving media
    function onActivity({ viewers, audio, media }) {
        viewerCount = viewers
        pipe?.emit('mirror', mirrorStatus())

        const wc = contents()
        if (!wc) return;

        if (media !== throttleOff) {
            throttleOff = media
            wc.setBackgroundThrottling(!media)
        }

        const mute = audio && !configManager.get().ytx_keep_pc_sound
        if (mute !== mirrorMuted) {
            mirrorMuted = mute
            wc.setAudioMuted(mute)
        }
    }

    const mirror = createMirror({
        toPage,
        onActivity,
        onFullscreen: () => { const win = getWindow(); win?.setFullScreen(!win.isFullScreen()) }
    })

    function mirrorStatus() {
        return {
            enabled: !!configManager.get().ytx_mirror,
            running: mirror.running() && !starting,
            viewers: viewerCount,
            port: configManager.get().ytx_mirror_port,
            error: mirrorError || null
        };
    }

    function mirrorLink() {
        const lan = Object.values(os.networkInterfaces()).flat()
            .filter((i) => i && i.family === 'IPv4' && !i.internal)
            .map((i) => i.address)
        const ip = lan.find((a) => a.startsWith('192.168.')) || lan[0] || '127.0.0.1'
        return `http://${ip}:${configManager.get().ytx_mirror_port}/?k=${mirrorToken()}`;
    }

    //a change made from outside has to reach the settings menu too
    async function setMirror(on) {
        configManager.update({ ytx_mirror: on })
        contents()?.send('config-update', configManager.get())
        await apply()
        const status = mirrorStatus()
        pipe.emit('mirror', status)
        return status;
    }

    function request(msg) {
        return new Promise((resolve, reject) => {
            if (!contents()) return reject(new Error('no window'));
            const rid = ++nextRequest
            const timer = setTimeout(() => { pending.delete(rid); reject(new Error('page did not answer')) }, 3000)
            pending.set(rid, { resolve, reject, timer })
            toPage({ ...msg, rid })
        });
    }

    async function handle(m) {
        //mirror commands work without a window
        if (m.cmd === 'mirror') {
            if (m.value === undefined) return mirrorStatus();
            if (typeof m.value !== 'boolean') throw new Error('value must be true or false');
            return setMirror(m.value);
        }
        if (m.cmd === 'mirrorLink') {
            if (!mirror.running()) throw new Error(mirrorError || 'mirror is off');
            return { link: mirrorLink() };
        }

        const win = getWindow()
        if (!win) throw new Error('no window');

        switch (m.cmd) {
            case 'now':
                return request({ cmd: 'now' });
            case 'play': case 'pause': case 'toggle': case 'seek': case 'rel': case 'next': case 'prev': case 'vol': case 'mute':
                return request({ cmd: 'control', a: m.cmd, v: Number.isFinite(m.value) ? m.value : 0 });
            case 'open':
                if (!/^[\w-]{11}$/.test(m.videoId || '')) throw new Error('bad videoId');
                win.webContents.send('deeplink', `https://www.youtube.com/watch?v=${m.videoId}`)
                return null;
            case 'window':
                if (m.action === 'show') win.showInactive()
                else if (m.action === 'minimize') win.minimize()
                else if (m.action === 'restore') win.restore()
                else if (m.action === 'focus') { win.restore(); win.focus() }
                else if (m.action === 'onTop') win.setAlwaysOnTop(m.value === true, 'screen-saver')
                else if (m.action === 'bounds') {
                    const { x, y, width } = m
                    if (![ x, y, width ].every(Number.isFinite) || width < 160) throw new Error('bad bounds');
                    win.setFullScreen(false)
                    win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(width * 9 / 16) })
                } else throw new Error('unknown window action');
                return null;
            default:
                throw new Error('unknown command');
        }
    }

    pipe = createPipe({
        handle,
        onSubscribers: (on) => { wantEvents = on; toPage({ cmd: 'events', on }) }
    })

    function pipeToken() {
        try {
            const saved = fs.readFileSync(tokenFile, 'utf-8').trim()
            if (saved) return saved;
        } catch {}
        const made = crypto.randomBytes(24).toString('hex')
        fs.mkdirSync(userData, { recursive: true })
        fs.writeFileSync(tokenFile, made, { mode: 0o600 })
        return made;
    }

    function mirrorToken() {
        let { ytx_mirror_token: token } = configManager.get()
        if (!token) {
            token = crypto.randomBytes(9).toString('base64url')
            configManager.update({ ytx_mirror_token: token })
        }
        return token;
    }

    function apply() {
        const config = configManager.get()

        if (config.ytx_overlay_link) pipe.start(address, pipeToken())
        else pipe.stop()

        if (!config.ytx_mirror) {
            mirrorError = ''
            mirror.stop()
        } else if (!mirror.running()) {
            starting = mirror.start(config.ytx_mirror_port, mirrorToken())
                .then(() => { mirrorError = '' })
                .catch((err) => {
                    mirrorError = `Cannot open port ${config.ytx_mirror_port} (${err.code || err.message})`
                    console.error('[ytx]', mirrorError)
                })
                .finally(() => { starting = null })
        }
        return starting;
    }

    ipcMain.on('ytx', (event, m) => {
        if (event.sender !== contents() || !m) return;

        if (m.t === 'ready') {
            //fresh page: restore what it should be doing
            if (wantEvents) toPage({ cmd: 'events', on: true })
            mirror.rehello()
        } else if (m.t === 'reply') {
            const p = pending.get(m.rid)
            if (!p) return;
            pending.delete(m.rid)
            clearTimeout(p.timer)
            if (m.error) p.reject(new Error(m.error))
            else p.resolve(m.data)
        } else if (m.t === 'event') {
            pipe.emit('now', m.data)
        } else {
            mirror.fromPage(m)
        }
    })

    //registered after upstream's handler, so the new config is already stored
    ipcMain.on('set-config', (event, changes) => {
        if (Object.keys(changes).some((key) => key.startsWith('ytx_'))) apply()
    })

    ipcMain.handle('ytx-copy-link', () => {
        const config = configManager.get()
        if (!config.ytx_mirror) return 'Turn mirroring on first';
        if (mirrorError) return mirrorError;

        const link = mirrorLink()
        clipboard.writeText(link)
        return `Copied ${link}`;
    })

    ipcMain.handle('ytx-clean-cache', async () => {
        const freed = await cache.cleanLive(session.defaultSession, sessionData)
        return `Freed ${(freed / 1048576).toFixed(1)} MB`;
    })

    app.on('will-quit', () => { mirror.stop(); pipe.stop() })

    apply()
}

module.exports = { early, setup }
