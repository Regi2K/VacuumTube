const { ipcRenderer } = require('electron')
const ui = require('../../util/ui')

const run = async (channel) => ui.toast('VacuumTube', await ipcRenderer.invoke(channel))

module.exports = () => ({
    id: 'ytx',
    rows: [
        { type: 'toggle', key: 'ytx_mirror', title: 'Mirror to other devices', description: 'Watch and control from a browser on your network.' },
        { type: 'button', title: 'Copy mirror link', description: 'The link includes your access token.', run: () => run('ytx-copy-link') },
        { type: 'toggle', key: 'ytx_keep_pc_sound', title: 'Keep sound on this PC', description: 'Otherwise this PC is muted while a viewer takes the sound.' },
        { type: 'toggle', key: 'ytx_overlay_link', title: 'Overlay link', description: 'Let a program on this PC control playback through a named pipe.' },
        { type: 'toggle', key: 'ytx_ssd_saver', title: 'Reduce SSD writes', description: 'Applies after a restart. Uses more bandwidth.' },
        { type: 'button', title: 'Clean cache now', description: 'You stay signed in.', run: () => run('ytx-clean-cache') },
        {
            type: 'toggle', title: 'Auto-clean cache at start', description: 'Cleans when the cache is over 250 MB.',
            id: 'ytx_cache_auto', get: (config) => config.ytx_cache_limit_mb > 0,
            set: (on) => require('../../config').set({ ytx_cache_limit_mb: on ? 250 : 0 })
        }
    ]
})
