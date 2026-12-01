import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";

/**
 * Settings hub API
 *
 *   GET    /api/settings                -> { apps: [{ app, updatedAt, deleted? }] }
 *   GET    /api/settings/:app           -> record (404 if none)
 *   PUT    /api/settings/:app           <- { data, updatedAt, base?, reset?, device? } -> record
 *   DELETE /api/settings/:app           -> 204 (the deleted record goes into history)
 *   GET    /api/settings/:app/history   -> { current, versions }   (versions newest first, up to 5)
 *   DELETE /api/settings/:app/history   -> 204 (forgets the app's history)
 *   POST   /api/settings/:app/restore   <- { savedAt }  -> record   (restores that history version)
 *
 * record = { app, data, updatedAt, savedAt, device?, resetAt?, restoredFrom?, meta? }
 *
 * Auth: "Authorization: Bearer <SETTINGS_TOKEN>" on every request.
 * CORS: only origins matching ALLOWED_ORIGINS (comma-separated, "*" wildcards).
 *
 * Conflicts (409 + the stored record):
 * - Merging clients send `base`, the savedAt of the hub copy they last merged
 *   with; any other save since then means they must merge again.
 * - Other clients: refused if the stored copy's updatedAt is newer.
 * - Clients send `reset`, the resetAt they last saw. A restore sets a new
 *   resetAt; a client that hasn't seen it yet is refused, so it adopts the
 *   restored settings instead of overwriting them.
 * Every write is a compare-and-set on the blob's etag.
 *
 * History: whenever a save replaces data that differs from the new data, the
 * replaced record is kept. The 5 most recent replaced records are kept per app.
 */

const DEFAULT_ORIGINS = [
  "https://markplaga.github.io",
  "https://*.netlify.app",
  "http://localhost:*",
  "http://127.0.0.1:*",
];
const APP_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_BYTES = 256 * 1024;
const HISTORY_SIZE = 5;

type Rec = {
  app: string; data: unknown; updatedAt: number; savedAt: number;
  device?: string; resetAt?: string; restoredFrom?: number;
  meta?: Record<string, unknown>; // the app's own wording for the history page (SettingsHub describe)
};

const titleOf = (rec: Rec) => {
  const t = (rec.meta?.describe as { title?: unknown } | undefined)?.title;
  return typeof t === "string" ? t.slice(0, 80) : "";
};
const cleanMeta = (m: unknown) =>
  m && typeof m === "object" && !Array.isArray(m) && JSON.stringify(m).length <= 8192 ? (m as Record<string, unknown>) : undefined;

const store = () => getStore({ name: "app-settings", consistency: "strong" });
const historyStore = () => getStore({ name: "app-settings-history", consistency: "strong" });

/** JSON with object keys sorted, so equal data always compares equal. */
const stable = (v: unknown) => JSON.stringify(v, (_, x) =>
  x && typeof x === "object" && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : x);

function originPatterns(): RegExp[] {
  const raw = Netlify.env.get("ALLOWED_ORIGINS");
  const list = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
  return list.map((p) => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*") + "$"));
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !originPatterns().some((re) => re.test(origin))) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/** Constant-time string comparison. */
function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

const cleanDevice = (d: unknown) => (typeof d === "string" ? d.replace(/[^\p{L}\p{N} ·()._-]/gu, "").slice(0, 60) : undefined);

async function readHistory(app: string): Promise<Rec[]> {
  const h = await historyStore().get(app, { type: "json" }) as { versions?: Rec[] } | null;
  return Array.isArray(h?.versions) ? h!.versions : [];
}

/** Keep `replaced` in history unless it holds the same data as what replaces it. */
async function remember(app: string, replaced: Rec | null, next: unknown) {
  if (!replaced || (next !== undefined && stable(replaced.data) === stable(next))) return;
  const versions = await readHistory(app);
  if (versions[0] && versions[0].savedAt === replaced.savedAt) return;
  versions.unshift(replaced);
  await historyStore().setJSON(app, { versions: versions.slice(0, HISTORY_SIZE) });
}

export default async (req: Request) => {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { ...cors, "Cache-Control": "no-store" } });

  // Browsers send this without credentials before every cross-origin PUT/POST/DELETE.
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  // The hub's own history page is always allowed.
  if (origin && origin !== new URL(req.url).origin && !cors["Access-Control-Allow-Origin"]) return json({ error: "origin not allowed" }, 403);

  const expected = Netlify.env.get("SETTINGS_TOKEN");
  if (!expected) return json({ error: "server not configured: SETTINGS_TOKEN is unset" }, 500);
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!safeEqual(token, expected)) return json({ error: "unauthorized" }, 401);

  const url = new URL(req.url);
  const [app = "", action = "", ...extra] = url.pathname.replace(/^\/api\/settings\/?/, "").split("/").filter(Boolean);
  const s = store();

  if (!app) {
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
    const [{ blobs }, { blobs: hist }] = await Promise.all([s.list(), historyStore().list()]);
    const live = new Set(blobs.map((b) => b.key));
    const apps = await Promise.all(blobs.map(async ({ key }) => {
      const meta = await s.getMetadata(key);
      return { app: key, updatedAt: (meta?.metadata?.updatedAt as number) ?? null, title: (meta?.metadata?.title as string) || undefined };
    }));
    for (const { key } of hist) if (!live.has(key)) apps.push({ app: key, updatedAt: null, deleted: true } as never);
    return json({ apps });
  }

  if (!APP_RE.test(app) || extra.length) return json({ error: "invalid app name (use a-z, 0-9, . _ -)" }, 400);

  if (action === "history") {
    if (req.method === "DELETE") {
      await historyStore().delete(app);
      return new Response(null, { status: 204, headers: cors });
    }
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
    const [current, versions] = await Promise.all([s.get(app, { type: "json" }), readHistory(app)]);
    return json({ current, versions });
  }

  if (action === "restore") {
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
    let body: { savedAt?: unknown };
    try { body = await req.json(); } catch { return json({ error: "invalid JSON" }, 400); }
    const version = (await readHistory(app)).find((v) => v.savedAt === body.savedAt);
    if (!version) return json({ error: "that version is no longer in history" }, 404);
    const entry = await s.getWithMetadata(app, { type: "json" });
    const current = entry ? (entry.data as Rec) : null;
    const now = Date.now();
    const rec: Rec = {
      app, data: version.data, updatedAt: now, savedAt: now,
      device: "Restored from history", resetAt: new Date(now).toISOString(), restoredFrom: version.savedAt,
      meta: current?.meta ?? version.meta,
    };
    const { modified } = await s.setJSON(app, rec, {
      metadata: { updatedAt: now, title: titleOf(rec) },
      ...(entry?.etag ? { onlyIfMatch: entry.etag } : { onlyIfNew: true }),
    });
    if (!modified) return json({ error: "settings changed while restoring; try again" }, 409);
    await remember(app, current, rec.data);
    return json(rec);
  }

  if (action) return json({ error: "not found" }, 404);

  switch (req.method) {
    case "GET": {
      const rec = await s.get(app, { type: "json" });
      return rec ? json(rec) : json({ error: "not found" }, 404);
    }
    case "PUT": {
      const text = await req.text();
      if (text.length > MAX_BYTES) return json({ error: `body over ${MAX_BYTES} bytes` }, 413);
      let body: { data?: unknown; updatedAt?: unknown; base?: unknown; reset?: unknown; device?: unknown; meta?: unknown };
      try { body = JSON.parse(text); } catch { return json({ error: "invalid JSON" }, 400); }
      if (body.data === undefined) return json({ error: "missing 'data'" }, 400);
      const updatedAt = typeof body.updatedAt === "number" ? body.updatedAt : Date.now();
      const force = url.searchParams.get("force") === "1";

      const entry = await s.getWithMetadata(app, { type: "json" });
      const current = entry ? (entry.data as Rec) : null;
      if (current && !force) {
        const staleReset = "reset" in body && (current.resetAt ?? null) !== (body.reset ?? null);
        const stale = "base" in body ? current.savedAt !== body.base : current.updatedAt > updatedAt;
        if (staleReset || stale) return json({ conflict: true, ...current }, 409);
      }

      const rec: Rec = { app, data: body.data, updatedAt, savedAt: Date.now(), device: cleanDevice(body.device), meta: cleanMeta(body.meta) ?? current?.meta };
      if (current?.resetAt) rec.resetAt = current.resetAt;
      // Compare-and-set, so two devices saving at the same moment can't both win.
      const { modified } = await s.setJSON(app, rec, {
        metadata: { updatedAt, title: titleOf(rec) },
        ...(force ? {} : entry?.etag ? { onlyIfMatch: entry.etag } : { onlyIfNew: true }),
      });
      if (!modified) {
        const latest = await s.get(app, { type: "json" });
        return json({ conflict: true, ...latest }, 409);
      }
      await remember(app, current, rec.data);
      return json(rec);
    }
    case "DELETE": {
      const current = await s.get(app, { type: "json" }) as Rec | null;
      await remember(app, current, undefined);
      await s.delete(app);
      return new Response(null, { status: 204, headers: cors });
    }
    default:
      return json({ error: "method not allowed" }, 405);
  }
};

export const config: Config = { path: ["/api/settings", "/api/settings/*"] };
