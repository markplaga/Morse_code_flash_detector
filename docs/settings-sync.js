/**
 * settings-sync.js: keep an app's settings in the central settings hub.
 *
 *   import { createSettingsSync } from "./settings-sync.js";
 *   const sync = createSettingsSync({ app: "my-app", hub: "https://<hub>.netlify.app" });
 *   let settings = sync.load({ theme: "dark" });   // instant, from this device
 *   sync.onRemote((s) => applySettings(s));        // newer copy from another device
 *   sync.save(settings);                           // local now, pushed to the hub shortly
 *
 * - Works offline: every save goes to localStorage first; unsent changes are
 *   pushed when the device is back online or the app is next opened.
 * - Newest change wins, by the time it was made (not the time it reached the hub).
 * - The access token is entered once per device and site (sync.setToken) and is
 *   shared by every app served from the same origin.
 */

const TOKEN_KEY = "settingsHub.token";
const PUSH_DELAY_MS = 800;

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

export function createSettingsSync({ app, hub, defaults = {} }) {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(app)) throw new Error(`settings-sync: invalid app name "${app}"`);
  const base = hub.replace(/\/+$/, "") + "/api/settings/" + app;
  const localKey = `settingsHub.app.${app}`;
  const listeners = { remote: new Set(), status: new Set() };
  let pushTimer = null, pushing = null;
  let status = { state: "off", message: "Not connected" };

  /** Local record: { data, updatedAt, dirty } */
  const readLocal = () => {
    try { return JSON.parse(ls.get(localKey)) || null; } catch { return null; }
  };
  const writeLocal = (rec) => ls.set(localKey, JSON.stringify(rec));

  function setStatus(state, message) {
    status = { state, message };
    listeners.status.forEach((cb) => cb(status));
  }

  const token = () => ls.get(TOKEN_KEY);

  async function request(method, body, query = "") {
    const res = await fetch(base + query, {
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
    if (res.status === 401) setStatus("error", "Token rejected. Re-enter it.");
    else setStatus("error", res.payload?.error || `Hub error ${res.status}`);
  }

  function adoptRemote(rec) {
    writeLocal({ data: rec.data, updatedAt: rec.updatedAt, dirty: false });
    const merged = { ...defaults, ...rec.data };
    listeners.remote.forEach((cb) => cb(merged));
  }

  /** Get the hub copy; adopt it if newer, push ours if ours is newer. */
  async function pull() {
    if (!token()) return setStatus("off", "Not connected");
    if (typeof navigator !== "undefined" && navigator.onLine === false) return setStatus("offline", "Offline; changes kept on this device");
    setStatus("syncing", "Syncing…");
    try {
      const res = await request("GET");
      const local = readLocal();
      if (res.status === 404) {
        if (local) return push();
        return setStatus("ok", "Synced");
      }
      if (res.status !== 200) return failed(res);
      const remote = res.payload;
      if (!local || remote.updatedAt > local.updatedAt) adoptRemote(remote);
      else if (local.dirty || local.updatedAt > remote.updatedAt) return push();
      setStatus("ok", "Synced");
    } catch {
      setStatus("offline", "Can't reach the hub; changes kept on this device");
    }
  }

  async function push() {
    const local = readLocal();
    if (!local || !token()) return;
    if (pushing) return pushing;
    pushing = (async () => {
      setStatus("syncing", "Saving…");
      try {
        const res = await request("PUT", { data: local.data, updatedAt: local.updatedAt });
        if (res.status === 409) { adoptRemote(res.payload); return setStatus("ok", "Synced (newer settings from another device)"); }
        if (res.status !== 200) return failed(res);
        const now = readLocal();
        if (now && now.updatedAt === local.updatedAt) writeLocal({ ...now, dirty: false });
        setStatus("ok", "Synced");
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
      queueMicrotask(pull);
      return { ...defaults, ...(local?.data || {}) };
    },
    /** Save locally now and push to the hub shortly after. */
    save(data) {
      writeLocal({ data, updatedAt: Date.now(), dirty: true });
      if (!token()) return;
      clearTimeout(pushTimer);
      pushTimer = setTimeout(push, PUSH_DELAY_MS);
    },
    pull,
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

if (typeof globalThis !== "undefined") globalThis.SettingsSync = { createSettingsSync };
