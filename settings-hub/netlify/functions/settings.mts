import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";

/**
 * Settings hub API
 *
 *   GET    /api/settings          -> { apps: [{ app, updatedAt }] }
 *   GET    /api/settings/:app     -> { app, data, updatedAt, savedAt }   (404 if none)
 *   PUT    /api/settings/:app     <- { data, updatedAt }                 -> stored record
 *   DELETE /api/settings/:app     -> 204
 *
 * Auth: "Authorization: Bearer <SETTINGS_TOKEN>" on every request.
 * CORS: only origins matching ALLOWED_ORIGINS (comma-separated, "*" wildcards).
 *
 * Conflicts: a PUT whose updatedAt is older than the stored one is refused with
 * 409 and the stored record, so a device that was offline can't overwrite
 * newer changes made elsewhere.
 */

const DEFAULT_ORIGINS = [
  "https://markplaga.github.io",
  "https://*.netlify.app",
  "http://localhost:*",
  "http://127.0.0.1:*",
];
const APP_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_BYTES = 256 * 1024;

const store = () => getStore({ name: "app-settings", consistency: "strong" });

function originPatterns(): RegExp[] {
  const raw = Netlify.env.get("ALLOWED_ORIGINS");
  const list = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
  return list.map((p) => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*") + "$"));
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !originPatterns().some((re) => re.test(origin))) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, PUT, DELETE, OPTIONS",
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

export default async (req: Request) => {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { ...cors, "Cache-Control": "no-store" } });

  // Browsers send this without credentials before every cross-origin PUT/DELETE.
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (origin && !cors["Access-Control-Allow-Origin"]) return json({ error: "origin not allowed" }, 403);

  const expected = Netlify.env.get("SETTINGS_TOKEN");
  if (!expected) return json({ error: "server not configured: SETTINGS_TOKEN is unset" }, 500);
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!safeEqual(token, expected)) return json({ error: "unauthorized" }, 401);

  const app = new URL(req.url).pathname.replace(/^\/api\/settings\/?/, "");
  const s = store();

  if (!app) {
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
    const { blobs } = await s.list();
    const apps = await Promise.all(blobs.map(async ({ key }) => {
      const meta = await s.getMetadata(key);
      return { app: key, updatedAt: (meta?.metadata?.updatedAt as number) ?? null };
    }));
    return json({ apps });
  }

  if (!APP_RE.test(app)) return json({ error: "invalid app name (use a-z, 0-9, . _ -)" }, 400);

  switch (req.method) {
    case "GET": {
      const rec = await s.get(app, { type: "json" });
      return rec ? json(rec) : json({ error: "not found" }, 404);
    }
    case "PUT": {
      const text = await req.text();
      if (text.length > MAX_BYTES) return json({ error: `body over ${MAX_BYTES} bytes` }, 413);
      let body: { data?: unknown; updatedAt?: unknown; base?: unknown };
      try { body = JSON.parse(text); } catch { return json({ error: "invalid JSON" }, 400); }
      if (body.data === undefined) return json({ error: "missing 'data'" }, 400);
      const updatedAt = typeof body.updatedAt === "number" ? body.updatedAt : Date.now();
      const force = new URL(req.url).searchParams.get("force") === "1";

      const entry = await s.getWithMetadata(app, { type: "json" });
      const current = entry ? (entry.data as { updatedAt: number; savedAt: number }) : null;
      if (current && !force) {
        // Merging clients send `base`: the savedAt of the hub copy they last
        // merged with. Any other save since then means they must merge again.
        if ("base" in body ? current.savedAt !== body.base : current.updatedAt > updatedAt) {
          return json({ conflict: true, ...current }, 409);
        }
      }

      const rec = { app, data: body.data, updatedAt, savedAt: Date.now() };
      // Compare-and-set, so two devices saving at the same moment can't both win.
      const { modified } = await s.setJSON(app, rec, {
        metadata: { updatedAt },
        ...(force ? {} : entry?.etag ? { onlyIfMatch: entry.etag } : { onlyIfNew: true }),
      });
      if (!modified) {
        const latest = await s.get(app, { type: "json" });
        return json({ conflict: true, ...latest }, 409);
      }
      return json(rec);
    }
    case "DELETE":
      await s.delete(app);
      return new Response(null, { status: 204, headers: cors });
    default:
      return json({ error: "method not allowed" }, 405);
  }
};

export const config: Config = { path: ["/api/settings", "/api/settings/*"] };
