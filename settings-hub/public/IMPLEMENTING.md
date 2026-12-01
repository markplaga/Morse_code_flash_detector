# Adding Settings Hub sync to an app

A standard recipe for adding cross-device settings sync, version history and the
standard **Sync across devices** panel to a static web app (GitHub Pages or Netlify).
It is written so a person or a coding agent can follow it top to bottom.

- Hub: https://markplaga-settings-hub.netlify.app
- This guide: https://markplaga-settings-hub.netlify.app/IMPLEMENTING.md
- Source: `settings-hub/` in the `markplaga/Morse_code_flash_detector` repository
- Working examples: `docs/app.js` in that repository (simple settings) and
  `index.html` in `markplaga/air-guitar` (saved layouts, using a merge)

## How it fits together

| Piece | Where it lives | Changes how often |
|---|---|---|
| `settings-hub-loader.js` | Copied into each app once | Never. Don't edit it. |
| `settings-hub.js` (sync engine + standard panel) | Served by the hub | Whenever sync is improved; every app picks it up |
| History page and API | The hub | Independently of apps |
| What the app syncs, and how it applies changes | The app (`getData` / `applyData`) | When the app's settings change |

The loader runs the hub's library from a cached copy (works offline, starts fast) and
fetches any newer version in the background; updates apply the next time the app opens.
**To change sync behaviour or the panel for every app, edit `settings-hub/public/settings-hub.js`
and deploy the hub. No app needs touching.**

## Recipe

### 1. Choose the app id
Lowercase, `a-z 0-9 . _ -`, e.g. the repository name: `air-guitar`. It never changes
after release: it names the app's data in the hub and on every device.

### 2. Add the loader
Download it into the app's folder, next to `index.html`:

```sh
curl -o settings-hub-loader.js https://markplaga-settings-hub.netlify.app/settings-hub-loader.js
```

(or copy `settings-hub/public/settings-hub-loader.js` from the hub's repository).
Include it **before** the app's own scripts:

```html
<script src="settings-hub-loader.js"></script>
```

### 3. Add the panel
Put an empty element where the app shows its settings. The panel renders inside it,
uses the surrounding font and text colour, and takes these optional CSS variables:

```html
<div id="sync-panel"
     style="--settings-hub-accent: #22d3ee; --settings-hub-accent-text: #0f172a; --settings-hub-radius: 12px"></div>
```

Give the element spacing (e.g. a top border and padding) that matches the app.
Don't build your own connect/status UI; that is what keeps every app consistent.

### 4. Decide what syncs
Sync **preferences and user-created content** (modes, speeds, themes, saved presets,
saved layouts). Don't sync:
- anything device-specific: camera choice, screen size, window positions, permissions
- secrets (API keys, passwords): they would be stored in each browser and in the hub
- large or binary data: the limit is 256 KB per app, as JSON

The synced data is one plain JSON object. Keep its keys stable across releases; when
you add a key, treat a missing key as "use the default".

### 5. Keep the app's own copy of its settings
The app stores its settings itself (e.g. one `localStorage` key) and loads them on
start, exactly as it would without sync. The hub copies them; it doesn't replace them.

```js
const DEFAULTS = { theme: "dark", speed: 5 };
const KEY = "my-app-settings-v1";
const settings = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return { ...DEFAULTS }; }
})();
function store() { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {} }
```

### 6. Connect to the hub

```js
SettingsHub.use({
  app: "my-app",
  panel: "#sync-panel",
  getData: () => ({ ...settings }),          // exactly what syncs, as plain JSON
  applyData: (data) => {                     // settings arrived from the hub
    Object.assign(settings, DEFAULTS, data); // missing keys fall back to defaults
    store();
    render();                                // update every control showing a setting
  },
  describe: { /* step 8 */ },
}).catch(() => {});                          // sync unavailable: the app works on its own
```

Rules:
- `applyData` must **not** call `SettingsHub.changed` or the app's own save-and-sync path.
- `getData` must return the same JSON for the same settings (no timestamps that change
  on every call, no `undefined` values).
- Call `use` once, at start-up, after the settings are loaded. It can be called before
  the library has loaded; it waits.

### 7. Report every change
After **every** change the user makes to synced settings (the same places that call `store()`):

```js
store();
SettingsHub.changed("my-app");
```

Changes are saved on the device immediately and sent to the hub about a second later.

### 8. Describe the settings for the history page
`describe` gives the hub's history page readable summaries ("Sending speed: 5 WPM → 13 WPM").
Everything is optional; undescribed keys are shown with their raw names.

```js
describe: {
  title: "My App",                          // name shown in the hub's app list
  ignore: ["updatedAt"],                    // keys to leave out of summaries
  fields: {
    speed: { label: "Sending speed", unit: "WPM", values: { 0: "Auto-detect" } },
    theme: { label: "Theme", values: { dark: "Dark", light: "Light" } },
    sound: { label: "Sound", values: { true: "on", false: "off" } },
    presets: {                              // a list of named items
      label: "preset",                      // "Added preset “Fast”"
      list: {
        key: "name",                        // what identifies an item
        count: "notes", countLabel: "notes",// "Added preset “Fast” (12 notes)"
        ignore: ["savedAt"],
        fields: { tempo: { label: "tempo", unit: "BPM" } },
      },
    },
  },
}
```

`values` maps stored values to words; `unit` is appended to other values.

### 9. Lists edited on several devices: add a merge
By default the newest change wins **for the whole object**. That's right for plain
preferences. If the app has a list people add to on more than one device (saved
presets, layouts, favourites), give it a `merge` so adding on one device never loses
an item added on another. Template (items keyed by `name`, each with a `savedAt` ISO
time, deletions kept as dated markers):

```js
function merge(a = {}, b = {}, { joining } = {}) {
  if (joining) {                       // first sync on this device: the hub (b) wins
    const hubNames = new Set((b.items || []).map((i) => i.name.toLowerCase()));
    a = { items: (a.items || []).filter((i) => !hubNames.has(i.name.toLowerCase())) }; // keep only local-only items
  }
  const deleted = {};
  for (const d of [a.deleted, b.deleted]) for (const [k, t] of Object.entries(d || {})) if (!deleted[k] || t > deleted[k]) deleted[k] = t;
  const byName = new Map();
  for (const i of [...(a.items || []), ...(b.items || [])]) {
    const k = i.name.toLowerCase(), cur = byName.get(k);
    if (!cur || i.savedAt > cur.savedAt || (i.savedAt === cur.savedAt && JSON.stringify(i) > JSON.stringify(cur))) byName.set(k, i);
  }
  const items = [...byName.values()]
    .filter((i) => !(deleted[i.name.toLowerCase()] >= i.savedAt))
    .sort((x, y) => (x.savedAt < y.savedAt ? -1 : x.savedAt > y.savedAt ? 1 : x.name < y.name ? -1 : 1));
  for (const i of items) delete deleted[i.name.toLowerCase()];
  return { ...b, ...a, items, deleted };   // other keys: adjust per app (e.g. newest-wins with a timestamp)
}
```

- The result must be deterministic: same inputs, same output, same order.
- Set `savedAt: new Date().toISOString()` whenever an item is saved; on delete, record
  `deleted[name.toLowerCase()] = new Date().toISOString()`, and include `deleted` in `getData`.
- `getData` should return data in the same canonical order `merge` produces
  (e.g. `return merge(data, data)`), so unchanged data compares equal.
- Single settings next to a list can't be merged by key; give each one a `…At` timestamp
  and keep the newer (see `mergeSyncData` in Air Strings).
- Add `deleted` and any `…At` keys to `describe.ignore`.

### 10. Service worker (if the app has one)
- Add `settings-hub-loader.js` to the precached files and bump the cache version.
- Leave cross-origin requests alone (requests to the hub must go to the network).
  Most app service workers already skip them; check.

### 11. Test before releasing
Use two browser profiles (or a normal and a private window) as two devices:
1. **First device:** change some settings, then connect (paste the token or open a connect
   link). The settings must stay as they were, and appear on the hub's history page.
2. **Second device:** change something different first, then connect. It must switch to
   the first device's settings.
3. **Ongoing:** change a setting on one; on the other switch away and back (or tap
   **Sync now**). It must update, and the controls must show the new value.
4. **Offline:** go offline on one, change something, come back online: it must sync.
5. **History:** open **Version history** from the panel; each change appears with a
   readable summary. Restore an older version; both devices switch to it.
6. Reload with the network off: the app and its settings still work, and the panel says it's offline.

### 12. Release
Commit the loader file with the app. Nothing needs changing in the hub. New apps
appear in the hub's history page after their first save.

## Behaviour reference

- **Sends** about 0.8 s after a change, when the app is hidden, and after a fetch that
  finds the hub missing something this device has.
- **Fetches** when the app opens, becomes visible, comes back online, on **Sync now**,
  and when connecting.
- **First sync of an app on a device:** if the hub has nothing yet, this device's settings
  are uploaded unchanged; otherwise the hub's copy wins (merges get `joining: true`).
- **Afterwards:** newest change wins for the whole object, or `merge` combines copies.
- **History:** the hub keeps the 5 previous versions per app (saves that change nothing
  are skipped). Restoring replaces settings on every device; unsent changes are
  discarded; the replaced version stays in history.
- **Token:** one per device per website; entering it in any app (or opening a connect
  link `…/#settings-token=…`) connects every app on that site.

## API reference

`SettingsHub` (defined by the loader; the library fills it in when loaded)

| Member | Description |
|---|---|
| `use(config)` | Connect an app. Returns a promise of a handle. `config`: `app`, `getData`, `applyData`, optional `panel`, `merge`, `describe`. |
| `changed(app)` | Report a change to an app's synced settings. Safe to call at any time. |
| `ready` | Promise that resolves when the library has loaded. If it can't load (offline on first use), the loader shows a note in the panel and retries when the device is back online. |
| `version` | Library version (after load). |
| `mountPanel(element, handle)` | Render another copy of the panel. Rarely needed. |

Handle: `changed()`, `pull()`, `status` (`{ state, message }`), `historyUrl`, `sync` (low-level engine).

## Changing the shared library or panel

Edit `settings-hub/public/settings-hub.js`, keep `use(config)`, `changed(app)` and the
`config` fields backwards compatible, bump `LIB_VERSION`, and deploy the hub. Apps
pick it up on their next launch, and the one after that if a cached copy runs first.
Test with an app before deploying: a broken library breaks sync in every app (the apps
themselves keep working).
