# Settings Hub

A small central store for the settings of web apps hosted on GitHub Pages and
Netlify, so the same settings follow you to every device.

- **Live:** https://markplaga-settings-hub.netlify.app (Netlify project `markplaga-settings-hub`)
- **Storage:** Netlify Blobs, store `app-settings`, one JSON record per app
- **Function:** `netlify/functions/settings.mts`
- **Client library + standard sync panel:** `public/settings-hub.js`, served at `/settings-hub.js`.
  Apps don't copy it; they load it through the loader.
- **Loader:** `public/settings-hub-loader.js`, copied into each app once and never edited.
- **Implementation guide:** [`public/IMPLEMENTING.md`](public/IMPLEMENTING.md), also served at `/IMPLEMENTING.md`

## API

Every request needs `Authorization: Bearer <SETTINGS_TOKEN>`.

| Method | Path | Does |
|---|---|---|
| GET | `/api/settings` | Lists apps with stored settings |
| GET | `/api/settings/:app` | Returns `{ app, data, updatedAt, savedAt }`, or 404 |
| PUT | `/api/settings/:app` | Body `{ data, updatedAt }`; saves it. Returns 409 with the stored record if the stored copy is newer (add `?force=1` to overwrite anyway) |
| DELETE | `/api/settings/:app` | Removes the app's settings (they go into history, so they can be restored) |
| GET | `/api/settings/:app/history` | `{ current, versions }`: the current record and up to 5 earlier ones, newest first |
| POST | `/api/settings/:app/restore` | Body `{ savedAt }`; makes that history version current on every device |
| DELETE | `/api/settings/:app/history` | Forgets the app's history |

PUT bodies may also carry `device` (a short label such as "iPhone · Safari", shown in the history)
and `reset` (the last restore the device has seen; see below).

App names: lowercase letters, digits, `.`, `_`, `-` (up to 64). Records are capped at 256 KB.

## Version history

The hub page (https://markplaga-settings-hub.netlify.app, or `sync.historyUrl` for one app) shows
each app's current settings and the 5 versions before them, with which device saved each and a
short summary of what that save changed. "Restore this version…" first shows what restoring
would change.

- A version is kept whenever a save or delete replaces settings with different data. Saves
  that change nothing don't use up a slot.
- Restoring makes that version current with a new `resetAt`. Every device replaces its own
  settings with the restored ones the next time it syncs, without merging, and any change it
  hadn't sent yet is discarded. The hub refuses saves from devices that haven't seen the restore
  yet, so a device can't overwrite it by accident.
- The settings that were current before a restore go into history, so a restore can be undone.
- Change summaries use per-app labels defined in `public/index.html` (`APPS`). Apps without an
  entry still get summaries, using their raw setting names.

## Configuration (Netlify environment variables)

| Variable | Required | Meaning |
|---|---|---|
| `SETTINGS_TOKEN` | yes | The shared secret every device sends |
| `ALLOWED_ORIGINS` | no | Comma-separated origins allowed to call the API from a browser; `*` is a wildcard. Default: `https://markplaga.github.io,https://*.netlify.app,http://localhost:*,http://127.0.0.1:*` |

Changing a variable takes effect on the next deploy.

To rotate the token: set a new `SETTINGS_TOKEN`, redeploy, then on each device
use **Disconnect** and connect again with the new token.

## Adding sync to an app

Follow [IMPLEMENTING.md](public/IMPLEMENTING.md). In short: copy `settings-hub-loader.js`
into the app, add a panel element, and call `SettingsHub.use({ app, panel, getData, applyData })`.

## Changing sync for every app

Sync behaviour and the panel live in `public/settings-hub.js`. Edit it, bump `LIB_VERSION`,
and deploy the hub. Apps pick up the new library the next time they open (they run their
cached copy first, then switch on the following launch). Keep `use(config)`,
`changed(app)` and the config fields backwards compatible. Don't change
`settings-hub-loader.js` unless unavoidable: every app has its own copy of it.

## Deploying

Deployed as a manual (CLI/API) deploy of this folder, which uses its own `netlify.toml`.
To deploy from Git instead, link the Netlify project to this repo with base directory `settings-hub`.
