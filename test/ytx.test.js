const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')
const cache = require('../src/ext/cache')
const { createMirror } = require('../src/ext/mirror')

test('cache cleaner removes caches and keeps sign-in data', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ytx-'))
    for (const dir of [ 'Cache', 'Local Storage' ]) {
        fs.mkdirSync(path.join(root, dir))
        fs.writeFileSync(path.join(root, dir, 'f'), 'x'.repeat(100))
    }
    fs.writeFileSync(path.join(root, 'Cookies'), 'c')

    assert.strictEqual(cache.cleanFiles(root), 100)
    assert.ok(fs.existsSync(path.join(root, 'Local Storage', 'f')))
    assert.ok(fs.existsSync(path.join(root, 'Cookies')))
})

test('mirror needs the token, and sleeps and drops viewers', async () => {
    const sent = []
    let activity;
    const mirror = createMirror({ toPage: (m) => sent.push(m), onActivity: (a) => { activity = a }, onFullscreen() {}, sleepDelay: 10 })
    const port = await mirror.start(0, 'tok', '127.0.0.1')
    const wait = () => new Promise((r) => setTimeout(r, 80))

    const bad = new WebSocket(`ws://127.0.0.1:${port}/ws?k=no`)
    const reply = await new Promise((r) => bad.on('message', (d) => r(JSON.parse(d))))
    assert.strictEqual(reply.t, 'auth')

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?k=tok`)
    await new Promise((r) => ws.on('open', r))
    ws.send(JSON.stringify({ cmd: 'want', a: false, v: true }))
    await wait()
    assert.strictEqual(activity.media, true)

    ws.send(JSON.stringify({ cmd: 'vis', hidden: true }))
    await wait()
    assert.strictEqual(activity.media, false)
    assert.ok(sent.some((m) => m.cmd === 'sleep' && m.on))

    ws.close()
    await wait()
    assert.strictEqual(activity.viewers, 0)
    mirror.stop()
})
