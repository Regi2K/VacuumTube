//LAN mirror server (port of YtWrap's StreamHost). media goes page -> viewer over WebRTC, this only does signalling
const fs = require('fs')
const path = require('path')
const http = require('http')
const crypto = require('crypto')
const { WebSocketServer } = require('ws')

const MAX_VIEWERS = 8
const SLEEP_DELAY = 2000 //ignore quick app switches
const PING_EVERY = 10000
const DEAD_AFTER = 30000

/**
 * toPage(msg)      - send a command to the page agent
 * onActivity(info) - { viewers, audio, media } whenever what viewers need changes
 * onFullscreen()
 */
function createMirror({ toPage, onActivity, onFullscreen, sleepDelay = SLEEP_DELAY }) {
    const viewers = new Map()
    let server = null, wss = null, pinger = null, seq = 0, lastState = null, probing = false, token = '';

    const playerHtml = () => fs.readFileSync(path.join(__dirname, 'player.html'))

    const send = (v, data) => {
        if (v.ws.readyState === 1) v.ws.send(typeof data === 'string' ? data : JSON.stringify(data))
    }

    function update() {
        const all = [ ...viewers.values() ]
        const audio = all.some((v) => v.a)
        const media = all.some((v) => v.a || (v.v && !v.asleep))
        const awake = all.some((v) => !v.asleep || v.a)

        //the page reports position once a second, only while someone can use it
        if (awake !== probing) {
            probing = awake
            toPage({ cmd: 'probe', on: awake })
        }

        onActivity({ viewers: viewers.size, audio, media })
    }

    function setSleep(v, asleep) {
        clearTimeout(v.sleepTimer)
        if (asleep === v.asleep) return;

        const apply = () => {
            v.asleep = asleep
            toPage({ cmd: 'sleep', id: v.id, on: asleep })
            update()
        }

        if (asleep) v.sleepTimer = setTimeout(apply, sleepDelay)
        else apply()
    }

    function onMessage(v, text) {
        let m;
        try { m = JSON.parse(text) } catch { return; }
        if (!m || typeof m !== 'object') return;

        const str = (key, max) => typeof m[key] === 'string' && m[key].length <= max ? m[key] : ''
        const num = (key) => Number.isFinite(m[key]) ? m[key] : 0

        switch (m.cmd) {
            case 'want':
                v.a = m.a === true
                v.v = m.v === true
                toPage({ cmd: 'want', id: v.id, a: v.a, v: v.v, sync: m.sync !== false, ip: v.ip, qh: v.qh, asleep: v.asleep, cfg: { maxH: 720, fps: 30, h264: true } })
                update()
                break;
            case 'vis':
                setSleep(v, m.hidden === true)
                break;
            case 'answer':
                toPage({ cmd: 'answer', id: v.id, sdp: str('sdp', 65536) })
                break;
            case 'cand':
                toPage({ cmd: 'cand', id: v.id, c: str('c', 1024), m: str('m', 64), i: num('i') })
                break;
            case 'q':
                v.qh = num('h')
                toPage({ cmd: 'q', id: v.id, h: v.qh })
                break;
            case 'play': case 'pause': case 'toggle': case 'seek': case 'rel': case 'next': case 'prev': case 'vol': case 'mute':
                toPage({ cmd: 'act', a: m.cmd, v: num('v') })
                break;
            case 'hfs':
                onFullscreen()
                break;
        }
    }

    function tokenOk(given) {
        const a = Buffer.from(given || ''), b = Buffer.from(token)
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    }

    function onConnection(ws, req) {
        ws.on('error', () => {})

        const url = new URL(req.url, 'http://x')
        if (!tokenOk(url.searchParams.get('k'))) {
            ws.send(JSON.stringify({ t: 'auth' }))
            return ws.close();
        }
        if (viewers.size >= MAX_VIEWERS) {
            ws.send(JSON.stringify({ t: 'err', m: 'Too many viewers' }))
            return ws.close();
        }

        const v = { id: `v${++seq}`, ws, ip: (req.socket.remoteAddress || '').replace(/^::ffff:/, ''), a: false, v: false, qh: 0, asleep: false, seen: Date.now() }
        viewers.set(v.id, v)

        if (!pinger) {
            pinger = setInterval(() => {
                for (const each of viewers.values()) {
                    if (Date.now() - each.seen > DEAD_AFTER) each.ws.terminate()
                    else if (each.ws.readyState === 1) each.ws.ping()
                }
            }, PING_EVERY)
        }

        ws.on('pong', () => { v.seen = Date.now() })
        ws.on('message', (data) => { v.seen = Date.now(); onMessage(v, data.toString()) })
        ws.on('close', () => {
            clearTimeout(v.sleepTimer)
            if (!viewers.delete(v.id)) return;
            toPage({ cmd: 'drop', id: v.id })
            if (!viewers.size) { clearInterval(pinger); pinger = null; lastState = null; }
            update()
        })

        send(v, { t: 'hello', host: true })
        if (lastState) send(v, lastState)
        update()
    }

    function start(port, newToken, host = '0.0.0.0') {
        if (server) return Promise.resolve();
        token = newToken

        const srv = http.createServer((req, res) => {
            const { pathname } = new URL(req.url, 'http://x')
            if (req.method !== 'GET' || ![ '/', '/index.html', '/player' ].includes(pathname)) {
                res.writeHead(404)
                return res.end();
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
            res.end(playerHtml())
        })

        const sockets = new WebSocketServer({
            noServer: true,
            maxPayload: 200000,
            perMessageDeflate: false
        })

        srv.on('upgrade', (req, socket, head) => {
            //a web page from another origin must not be able to drive the stream
            const { origin, host: hostHeader } = req.headers
            let same = true;
            if (origin) try { same = new URL(origin).host === hostHeader } catch { same = false }
            if (!same || !req.url.startsWith('/ws')) return socket.destroy();

            sockets.handleUpgrade(req, socket, head, (ws) => onConnection(ws, req))
        })

        server = srv
        wss = sockets

        return new Promise((resolve, reject) => {
            srv.once('error', (err) => { server = null; wss = null; reject(err) })
            srv.listen(port, host, () => resolve(srv.address().port))
        })
    }

    function stop() {
        if (!server) return;
        for (const v of viewers.values()) { clearTimeout(v.sleepTimer); v.ws.terminate() }
        viewers.clear()
        clearInterval(pinger)
        pinger = null
        lastState = null
        probing = false
        wss.close()
        server.close()
        server = null
        wss = null
        toPage({ cmd: 'halt' })
        onActivity({ viewers: 0, audio: false, media: false })
    }

    //messages from the page agent
    function fromPage(m) {
        if (m.t === 'rtc') {
            const v = viewers.get(m.id)
            if (v) send(v, m.p)
        } else if (m.t === 'state') {
            lastState = JSON.stringify({ t: 'state', st: m.st })
            for (const v of viewers.values()) if (!v.asleep && v.ws.bufferedAmount < 65536) send(v, lastState)
        } else if (m.t === 'restream') {
            const v = viewers.get(m.id)
            if (v) send(v, { t: 'hello', host: true })
        }
    }

    //the page was reloaded and its streamer is gone, so viewers renegotiate
    function rehello() {
        probing = false
        for (const v of viewers.values()) send(v, { t: 'hello', host: true })
        if (viewers.size) update()
    }

    return { start, stop, fromPage, rehello, running: () => !!server }
}

module.exports = { createMirror }
