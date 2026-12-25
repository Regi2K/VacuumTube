# Fork notes

Based on VacuumTube commit 522593f (2.1.3). MIT, original copyright in LICENSE.

## Added (new files, no upstream conflicts)
`src/ext/`, `src/preload/modules/ytx/`, `src/preload/modules/settings/ytx-section.js`, `test/ytx.test.js`, `PROTOCOL.md`

## Upstream files edited (check these after a merge)
- `src/index.js`: require `./ext`, call `ext.early` and `ext.setup`, stub the auto-updater, `get-config` reads the live config
- `src/config.js`: `ytx_*` defaults
- `src/preload/modules/settings/schema.js`: one line for the settings section
- `locale/en.json`: section title
- `package.json`: `ws` dependency

## Updating
    git remote add upstream https://github.com/shy1132/VacuumTube
    git fetch upstream && git merge upstream/main && npm ci && npm test

## Build
    npm ci
    npm start                 (run)
    npm run windows:build     (installer and portable zip)
