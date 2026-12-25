//local link for external programs (game overlay): named pipe on windows, unix socket elsewhere
//one JSON object per line in both directions. see PROTOCOL.md
const net = require('net')
const fs = require('fs')

const MAX_LINE = 8192

/** handle(msg) returns (a promise of) the reply data. onSubscribers(bool) is called when events become wanted or unwanted */
function createPipe({ handle, onSubscribers }) {
    const clients = new Set()
    let server = null, subscribed = false;

    const write = (c, obj) => {
        if (c.socket.destroyed) return;
        if (c.socket.writableLength > 262144) return c.socket.destroy(); //a client that stopped reading
        c.socket.write(JSON.stringify(obj) + '\n')
    }

    function refresh() {
        const now = [ ...clients ].some((c) => c.events)
        if (now === subscribed) return;
        subscribed = now
        onSubscribers(now)
    }

    async function onLine(c, line, token) {
        let m;
        try { m = JSON.parse(line) } catch { return write(c, { ok: false, error: 'bad json' }); }
        if (!m || typeof m !== 'object') return write(c, { ok: false, error: 'bad message' });

        const reply = (body) => write(c, { id: m.id, ...body })

        if (!c.authed) {
            if (m.cmd !== 'auth' || m.token !== token) {
                reply({ ok: false, error: 'auth required' })
                return c.socket.end();
            }
            c.authed = true
            return reply({ ok: true, data: { protocol: 1 } });
        }

        if (m.cmd === 'subscribe' || m.cmd === 'unsubscribe') {
            c.events = m.cmd === 'subscribe'
            reply({ ok: true })
            return refresh();
        }

        try {
            reply({ ok: true, data: await handle(m) })
        } catch (err) {
            reply({ ok: false, error: err.message })
        }
    }

    function start(address, token) {
        if (server) return;
        if (process.platform !== 'win32') try { fs.unlinkSync(address) } catch {}

        server = net.createServer((socket) => {
            const c = { socket, authed: false, events: false }
            clients.add(c)

            let buffer = '';
            socket.setEncoding('utf8')
            socket.on('data', (chunk) => {
                buffer += chunk
                let end;
                while ((end = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, end).trim()
                    buffer = buffer.slice(end + 1)
                    if (line) void onLine(c, line, token)
                }
                if (buffer.length > MAX_LINE) socket.destroy()
            })
            socket.on('error', () => {})
            socket.on('close', () => { clients.delete(c); refresh() })
        })

        server.on('error', (err) => { console.error('[ytx] overlay link failed', err.message); server = null })
        server.listen(address)
    }

    function stop() {
        if (!server) return;
        for (const c of clients) c.socket.destroy()
        clients.clear()
        server.close()
        server = null
        refresh()
    }

    function emit(event, data) {
        for (const c of clients) if (c.events) write(c, { event, data })
    }

    return { start, stop, emit }
}

module.exports = { createPipe }
