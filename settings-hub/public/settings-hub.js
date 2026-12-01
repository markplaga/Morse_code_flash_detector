/**
 * settings-hub.js: Settings Hub client library, served by the hub.
 *
 * Apps don't copy this file. They include settings-hub-loader.js once, which
 * runs this library from the hub (with an offline copy), so changes here reach
 * every app the next time it opens. See IMPLEMENTING.md.
 *
 *   SettingsHub.use({
 *     app: "my-app",
 *     panel: "#sync-panel",                 // standard "Sync across devices" panel
 *     getData: () => ({ ...settings }),     // the synced settings, as plain JSON
 *     applyData: (data) => { ... },         // apply settings from the hub
 *   });
 *   SettingsHub.changed("my-app");          // after every change to those settings
 *
 * Sync rules (unchanged from v1):
 * - Works offline: every change is kept on the device first; unsent changes are
 *   pushed when the device is back online or the app is next opened.
 * - Without `merge`, the newest change wins, by the time it was made.
 * - With `merge(local, remote, { joining })`, both copies are combined instead
 *   (for lists such as saved items). It must be deterministic.
 * - First connection: if the hub has nothing for this app yet, this device's
 *   settings are uploaded as they are. If the hub already has settings, the
 *   hub's copy wins on this device's first sync (with merge, `joining` is true
 *   and merge should prefer `remote` wherever the two disagree).
 * - The access token is entered once per device and site and is shared by
 *   every app served from the same origin.
 * - Version history: the hub keeps the 5 previous versions of each app's
 *   settings. Restoring a version replaces the settings on every device,
 *   discarding changes that were not yet sent; the replaced version stays in
 *   history.
 */
(function () {
  const TOKEN_KEY = "settingsHub.token";
  const PUSH_DELAY_MS = 800;

  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
  };

  /** JSON with object keys sorted, so equal data always compares equal. */
  const stable = (v) => JSON.stringify(v, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x);
  const same = (a, b) => stable(a) === stable(b);

  /** A short label for this device, e.g. "iPhone · Safari", stored with each save. */
  function deviceLabel() {
    try {
      const ua = navigator.userAgent;
      const os = /iPhone/.test(ua) ? "iPhone"
        : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad"
        : /Android/.test(ua) ? "Android" : /CrOS/.test(ua) ? "Chromebook"
        : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
      const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox|FxiOS/.test(ua) ? "Firefox"
        : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
      const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
      return `${os} · ${browser}${installed ? " (app)" : ""}`;
    } catch { return "Device"; }
  }

  // Connect link: opening an app as .../#settings-token=<token> stores the
  // token for this site and removes it from the address bar. The part after
  // "#" is never sent to the web server.
  try {
    const m = /(?:^#|&)settings-token=([^&]+)/.exec(location.hash);
    if (m) {
      ls.set(TOKEN_KEY, decodeURIComponent(m[1]).trim());
      const rest = location.hash.replace(/(^#|&)settings-token=[^&]+/, "$1").replace(/^#&/, "#").replace(/^#$/, "");
      history.replaceState(null, "", location.pathname + location.search + rest);
    }
  } catch { /* not in a browser page */ }

  function createSettingsSync({ app, hub, defaults = {}, merge = null, meta = null }) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(app)) throw new Error(`settings-sync: invalid app name "${app}"`);
    const base = hub.replace(/\/+$/, "") + "/api/settings/" + app;
    const localKey = `settingsHub.app.${app}`;
    const listeners = { remote: new Set(), status: new Set() };
    let pushTimer = null, pushing = null;
    let status = { state: "off", message: "Not connected" };

    /**
     * Local record: { data, updatedAt, dirty, base, reset }
     * base: savedAt of the hub copy last synced with (null until the first sync).
     * reset: resetAt of the last restore seen (null if none).
     */
    const readLocal = () => {
      try { return JSON.parse(ls.get(localKey)) || null; } catch { return null; }
    };
    const writeLocal = (rec) => ls.set(localKey, JSON.stringify(rec));

    function setStatus(state, message) {
      status = { state, message };
      listeners.status.forEach((cb) => cb(status));
    }

    const token = () => ls.get(TOKEN_KEY);
    const notify = (data) => { const s = { ...defaults, ...data }; listeners.remote.forEach((cb) => cb(s)); };

    async function request(method, body) {
      const res = await fetch(base, {
        method,
        headers: { Authorization: `Bearer ${token()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
      let payload = null;
      try { payload = await res.json(); } catch { /* empty body */ }
      return { status: res.status, payload };
    }

    function failed(res) {
      if (res.status === 401) setStatus("unauthorized", "The hub rejected this token.");
      else if (res.status === 403 && res.payload?.error === "origin not allowed") {
        setStatus("error", `The hub doesn't accept this site (${location.origin}). Add it to ALLOWED_ORIGINS.`);
      } else setStatus("error", `Hub error ${res.status}: ${res.payload?.error || "unknown"}`);
    }

    /**
     * Bring the local copy in line with the hub's record.
     * Returns true when the local copy now holds something the hub lacks.
     */
    function reconcile(remote) {
      const local = readLocal();
      const base = remote.savedAt;
      const reset = remote.resetAt ?? null;
      // Never synced this app on this device: the hub's copy takes priority.
      const joining = !local || local.base == null;
      // A version was restored from history since this device last synced:
      // the restored settings replace this device's, unsent changes included.
      const restored = !!local && !joining && reset !== (local.reset ?? null);
      if (!local || restored || (joining && !merge)) {
        writeLocal({ data: remote.data, updatedAt: remote.updatedAt, dirty: false, base, reset });
        notify(remote.data);
        return false;
      }
      if (!merge) {
        if (remote.updatedAt > local.updatedAt) {
          writeLocal({ data: remote.data, updatedAt: remote.updatedAt, dirty: false, base, reset });
          notify(remote.data);
          return false;
        }
        writeLocal({ ...local, reset });
        return local.dirty || local.updatedAt > remote.updatedAt;
      }
      const merged = merge(local.data, remote.data, { joining });
      if (!same(merged, local.data)) notify(merged);
      if (same(merged, remote.data)) {
        writeLocal({ data: merged, updatedAt: remote.updatedAt, dirty: false, base, reset });
        return false;
      }
      writeLocal({ data: merged, updatedAt: Math.max(Date.now(), remote.updatedAt + 1), dirty: true, base, reset });
      return true;
    }

    /** Get the hub copy and reconcile; push if ours has something the hub lacks. */
    async function pull() {
      if (!token()) return setStatus("off", "Not connected");
      if (typeof navigator !== "undefined" && navigator.onLine === false) return setStatus("offline", "Offline; changes kept on this device");
      setStatus("syncing", "Syncing…");
      try {
        const res = await request("GET");
        if (res.status === 404) {
          if (readLocal()) return push();
          return setStatus("ok", "Synced");
        }
        if (res.status !== 200) return failed(res);
        if (reconcile(res.payload)) return push();
        setStatus("ok", "Synced");
      } catch {
        setStatus("offline", "Can't reach the hub; changes kept on this device");
      }
    }

    function push() {
      if (!readLocal() || !token()) return Promise.resolve();
      if (pushing) return pushing;
      pushing = (async () => {
        setStatus("syncing", "Saving…");
        try {
          for (let attempt = 0; attempt < 3; attempt++) {
            const local = readLocal();
            const res = await request("PUT", {
              data: local.data, updatedAt: local.updatedAt, device: deviceLabel(),
              ...(meta ? { meta } : {}),
              // The hub refuses the save if a version was restored that we haven't seen.
              reset: local.reset ?? null,
              // With merge, the hub refuses the save if anyone saved since we last merged.
              ...(merge ? { base: local.base ?? null } : {}),
            });
            if (res.status === 409) {
              // The hub has a newer copy from another device.
              if (reconcile(res.payload)) continue;
              return setStatus("ok", "Synced (with changes from another device)");
            }
            if (res.status !== 200) return failed(res);
            const now = readLocal();
            if (now) writeLocal({ ...now, dirty: now.updatedAt === local.updatedAt ? false : now.dirty, base: res.payload.savedAt, reset: res.payload.resetAt ?? null });
            return setStatus("ok", "Synced");
          }
          setStatus("error", "Could not settle changes with the hub; will retry");
        } catch {
          setStatus("offline", "Can't reach the hub; will retry");
        } finally {
          pushing = null;
        }
      })();
      return pushing;
    }

    if (typeof window !== "undefined") {
      window.addEventListener("online", () => pull());
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") pull();
        else if (readLocal()?.dirty) { clearTimeout(pushTimer); push(); }
      });
    }

    return {
      /** Settings from this device right away, then checks the hub in the background. */
      load(extraDefaults = {}) {
        Object.assign(defaults, extraDefaults);
        const local = readLocal();
        setTimeout(pull, 0);
        return { ...defaults, ...(local?.data || {}) };
      },
      /** The data last saved or synced on this device, or null. */
      current() { return readLocal()?.data ?? null; },
      /** Save locally now and push to the hub shortly after. */
      save(data) {
        const prev = readLocal();
        writeLocal({ data, updatedAt: Date.now(), dirty: true, base: prev?.base ?? null, reset: prev?.reset ?? null });
        if (!token()) return;
        clearTimeout(pushTimer);
        pushTimer = setTimeout(push, PUSH_DELAY_MS);
      },
      pull,
      /** The hub's version-history page for this app. */
      historyUrl: hub.replace(/\/+$/, "") + "/#app=" + encodeURIComponent(app),
      onRemote(cb) { listeners.remote.add(cb); return () => listeners.remote.delete(cb); },
      onStatus(cb) { listeners.status.add(cb); cb(status); return () => listeners.status.delete(cb); },
      get status() { return status; },
      hasToken: () => !!token(),
      /** Store the hub token for this device (all apps on this origin share it). */
      async setToken(t) {
        ls.set(TOKEN_KEY, t.trim());
        await pull();
        return status.state === "ok";
      },
      clearToken() { ls.del(TOKEN_KEY); setStatus("off", "Not connected"); },
    };
  }


  // ================================================================== SettingsHub 2: use() + standard panel

  const LIB_VERSION = "2.0.0";
  const HUB_DEFAULT = "https://markplaga-settings-hub.netlify.app";
  const handles = new Map(); // app -> handle

  /**
   * Connect an app. config:
   *   app        id, e.g. "air-guitar" (a-z 0-9 . _ -)
   *   getData()  -> the app's synced settings now, as plain JSON
   *   applyData(data)  apply settings from the hub: update state, persist, refresh UI.
   *                    Must not call changed().
   *   panel      optional selector or element where the standard panel goes
   *   merge      optional (local, remote, { joining }) -> combined data, for lists
   *   describe   optional wording for the hub's history page (see IMPLEMENTING.md)
   */
  function use(cfg) {
    const { app, getData, applyData, merge = null, describe = null } = cfg || {};
    if (typeof getData !== "function" || typeof applyData !== "function") throw new Error("SettingsHub.use: getData and applyData are required");
    if (handles.has(app)) return handles.get(app);
    const hub = (cfg.hub || globalThis.SettingsHub?.hub || HUB_DEFAULT).replace(/\/+$/, "");
    const sync = createSettingsSync({ app, hub, merge, meta: describe ? { describe } : null });
    sync.onRemote((data) => { try { applyData(data); } catch (e) { console.error("SettingsHub: applyData failed", e); } });
    let timer = null;
    const capture = () => {
      let data;
      try { data = getData(); } catch (e) { return console.error("SettingsHub: getData failed", e); }
      if (data === undefined) return;
      const cur = sync.current();
      if (cur === null || !same(cur, data)) sync.save(data);
    };
    const handle = {
      app, sync, historyUrl: sync.historyUrl,
      /** Call after every change to the synced settings. */
      changed() { clearTimeout(timer); timer = setTimeout(capture, 0); },
      pull: () => sync.pull(),
      get status() { return sync.status; },
    };
    handles.set(app, handle);
    // Record what is on this device now (including changes made while the
    // library wasn't loaded), then check the hub.
    capture();
    sync.load();
    if (cfg.panel) mountPanel(cfg.panel, handle);
    return handle;
  }

  const PANEL_CSS = `
    :host { display: block; color: inherit; font: inherit; --acc: var(--settings-hub-accent, #3b82f6); --r: var(--settings-hub-radius, 10px); }
    [hidden] { display: none !important; }
    .p { display: grid; gap: 8px; }
    .head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .title { font-weight: 600; }
    .status { font-size: .85em; display: inline-flex; align-items: center; gap: 6px; }
    .status::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--dot, currentColor); flex: none; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    input { flex: 1 1 160px; min-width: 0; font: inherit; color: inherit; min-height: 40px; padding: 0 12px;
      background: color-mix(in srgb, currentColor 7%, transparent); border: 1px solid color-mix(in srgb, currentColor 25%, transparent); border-radius: var(--r); }
    input:focus-visible, button:focus-visible, a:focus-visible { outline: 2px solid var(--acc); outline-offset: 1px; }
    button, a.btn { font: inherit; color: inherit; min-height: 40px; padding: 0 14px; cursor: pointer; text-decoration: none;
      display: inline-flex; align-items: center; justify-content: center; flex: 1 1 auto;
      background: color-mix(in srgb, currentColor 9%, transparent); border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: var(--r); }
    button.primary { flex: 0 0 auto; background: var(--acc); color: var(--settings-hub-accent-text, #fff); border-color: transparent; font-weight: 600; }
    button:disabled { opacity: .6; cursor: default; }
    .note { margin: 0; font-size: .82em; opacity: .7; }
  `;

  const STATE_DOT = { ok: "#22c55e", syncing: "var(--acc)", offline: "#f59e0b", error: "#ef4444", unauthorized: "#ef4444", off: "color-mix(in srgb, currentColor 45%, transparent)" };

  /** Render the standard "Sync across devices" panel into an element. */
  function mountPanel(target, handle) {
    const host = typeof target === "string" ? document.querySelector(target) : target;
    if (!host) return console.warn("SettingsHub: panel element not found:", target);
    const root = host.shadowRoot || host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${PANEL_CSS}</style>
      <section class="p" part="panel">
        <div class="head"><span class="title">Sync across devices</span><span class="status" role="status" aria-live="polite"></span></div>
        <form class="row connect">
          <input type="password" placeholder="Settings hub token" autocomplete="current-password" aria-label="Settings hub token">
          <button type="submit" class="primary">Connect</button>
        </form>
        <div class="row connected">
          <button type="button" class="now">Sync now</button>
          <a class="btn history" target="_blank" rel="noopener">Version history</a>
          <button type="button" class="off" title="Stops syncing for every app on this site on this device">Disconnect</button>
        </div>
        <p class="note"></p>
      </section>`;
    const $ = (s) => root.querySelector(s);
    const { sync } = handle;
    let lastOk = null, override = null;
    $(".history").href = handle.historyUrl;
    const render = ({ state, message }) => {
      if (state === "ok") lastOk = new Date();
      const connected = sync.hasToken();
      $(".status").textContent = override || message;
      $(".status").style.setProperty("--dot", STATE_DOT[state] || "currentColor");
      $(".connect").hidden = connected;
      $(".connected").hidden = !connected;
      $(".note").textContent = connected
        ? `Changes save on this device and sync to your other devices.${lastOk ? ` Last synced ${lastOk.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : ""}`
        : "Enter your settings hub token once on this device. It connects every app on this site.";
    };
    sync.onStatus((s) => { override = null; render(s); });
    $(".connect").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("input"), btn = $(".connect button");
      if (!input.value.trim()) return;
      btn.disabled = true;
      const ok = await sync.setToken(input.value);
      btn.disabled = false;
      if (ok) input.value = "";
      else if (sync.status.state === "unauthorized") {
        sync.clearToken();
        override = "That token was rejected. Check it was copied exactly.";
        render({ state: "error", message: override });
      }
    });
    $(".now").addEventListener("click", () => sync.pull());
    $(".off").addEventListener("click", () => sync.clearToken());
  }

  const api = {
    version: LIB_VERSION,
    use,
    mountPanel,
    createSettingsSync,
    /** Same as handle.changed(), by app id. */
    changed(app) { handles.get(app)?.changed(); },
    get(app) { return handles.get(app) || null; },
  };
  globalThis.SettingsSync = { createSettingsSync }; // for code written against v1
  const stub = globalThis.SettingsHub;
  if (stub && typeof stub._attach === "function") stub._attach(api);
  else globalThis.SettingsHub = { hub: HUB_DEFAULT, ...api, ready: Promise.resolve(api) };
})();
