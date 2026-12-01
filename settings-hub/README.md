# Settings Hub

A small central store for the settings of web apps hosted on GitHub Pages and
Netlify, so the same settings follow you to every device.

- **Live:** https://markplaga-settings-hub.netlify.app (Netlify project `markplaga-settings-hub`)
- **Storage:** Netlify Blobs, store `app-settings`, one JSON record per app
- **Function:** `netlify/functions/settings.mts`
- **Client:** `public/settings-sync.js` (also served at `/settings-sync.js`)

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

## Adding sync to another app

1. Copy `public/settings-sync.js` into the app (keeping a local copy means the app still works offline).
2. In the app:

   ```js
   // <script src="settings-sync.js"></script>, or in a module: import "./settings-sync.js";
   const sync = SettingsSync.createSettingsSync({ app: "my-app", hub: "https://markplaga-settings-hub.netlify.app" });
   const settings = sync.load({ theme: "dark" });                      // defaults; returns local copy instantly
   sync.onRemote((s) => { Object.assign(settings, s); updateUI(); });  // newer copy from another device
   // whenever the user changes a setting:
   sync.save({ ...settings });
   ```

3. Give the user a place to enter the token once per device: `await sync.setToken(value)`.
   It is stored under `settingsHub.token` in `localStorage`, so every app on the same
   origin (e.g. all apps under `markplaga.github.io`) shares it.

Do not call `sync.save` from inside `onRemote`; that would push the same data back.

**First connection.** When a device syncs an app for the first time: if the hub has
nothing for that app yet, the device's current settings are uploaded unchanged. If the
hub already has settings from another device, the hub's copy wins on this device
(merging apps get `joining: true` and keep the hub's version of anything both copies
have). "First time" is per app and per device, so it also applies when an app picks up
a token that was entered in another app on the same site.

After that, by default the newest change wins. For lists that can be edited on several devices
(saved items, presets), pass `merge(local, remote)` to combine the two copies instead;
see the Air Strings app for an example that merges saved layouts by name and keeps
deletions as timestamped tombstones.

Don't store secrets (API keys, passwords) here: the token lives in each browser's storage.

## Deploying

Deployed as a manual (CLI/API) deploy of this folder, which uses its own `netlify.toml`.
To deploy from Git instead, link the Netlify project to this repo with base directory `settings-hub`.
