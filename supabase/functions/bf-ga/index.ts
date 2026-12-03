// bf-ga: Google Analytics visits, users and purchases for the dashboard (repo
// NaimFyxx/black-friday-2026). READ ONLY on Google Analytics.
//
//   { key, from, to, property?, by? }
//     property: "app" (Fyxx App, 216427068, the default) or "web" (Fyxx Website, 373767974)
//     by: one of "date" (default), "source", "channel", "os"
//   -> { status, property, rows: [{ key, sessions, users, newUsers, addToCarts,
//                                   checkouts, purchases, revenue }] }
//
// Uses Pulse's Google robot (GA_SERVICE_ACCOUNT_JSON, a Viewer on both
// properties), with the owner's OK on 3 Dec 2026. Touches no Pulse table or
// function. Only the site's server may call it: `key` must match
// bf_settings.edge_key.

import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const PROPERTIES: Record<string, string> = { app: "216427068", web: "373767974" };
const DIMENSIONS: Record<string, string[]> = {
  date: ["date"],
  source: ["sessionSource", "sessionMedium"],
  channel: ["sessionDefaultChannelGroup"],
  os: ["operatingSystem"],
};
const METRICS = [
  "sessions",
  "activeUsers",
  "newUsers",
  "addToCarts",
  "checkouts",
  "ecommercePurchases",
  "purchaseRevenue",
];

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
async function sameString(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const b64url = (bytes: Uint8Array) => {
  let s = "";
  for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlText = (t: string) => b64url(new TextEncoder().encode(t));

let cached: { token: string; expires: number } | null = null;
async function accessToken(): Promise<string> {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const raw = Deno.env.get("GA_SERVICE_ACCOUNT_JSON");
  if (!raw) throw new Error("GA_SERVICE_ACCOUNT_JSON is not set");
  const sa = JSON.parse(raw) as { client_email: string; private_key: string; token_uri?: string };
  const now = Math.floor(Date.now() / 1000);
  const aud = sa.token_uri ?? "https://oauth2.googleapis.com/token";
  const claim = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    aud,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${b64urlText(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64urlText(JSON.stringify(claim))}`;
  const pem = sa.private_key
    .replace(/\\n/g, "\n")
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)),
  );
  const res = await fetch(aud, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${b64url(sig)}`,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed (${res.status})`);
  cached = {
    token: body.access_token,
    expires: Date.now() + (Number(body.expires_in ?? 3600) - 120) * 1000,
  };
  return cached.token;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad JSON" }, 400);
  }
  const { data: k } = await db
    .from("bf_settings")
    .select("value")
    .eq("key", "edge_key")
    .maybeSingle();
  const edgeKey = typeof k?.value === "string" ? k.value : null;
  if (!edgeKey || typeof body?.key !== "string" || !(await sameString(body.key, edgeKey))) {
    return json({ error: "Not allowed" }, 403);
  }
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(String(body.from)) || !day.test(String(body.to)))
    return json({ error: "Bad range" }, 400);
  const propName = String(body.property ?? "app");
  const property = PROPERTIES[propName];
  const dims = DIMENSIONS[String(body.by ?? "date")];
  if (!property || !dims) return json({ error: "Bad property or by" }, 400);

  try {
    const res = await fetch(
      `https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await accessToken()}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          dateRanges: [{ startDate: body.from, endDate: body.to }],
          dimensions: dims.map((name) => ({ name })),
          metrics: METRICS.map((name) => ({ name })),
          orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
          limit: 500,
        }),
      },
    );
    const r = await res.json().catch(() => ({}));
    if (!res.ok)
      return json({
        status: "error",
        message: `GA ${res.status} ${JSON.stringify(r).slice(0, 300)}`,
      });
    // deno-lint-ignore no-explicit-any
    const rows = (r.rows ?? []).map((x: any) => {
      const d = (x.dimensionValues ?? []).map((v: { value?: string }) => v.value ?? "");
      const m = (x.metricValues ?? []).map((v: { value?: string }) => Number(v.value) || 0);
      return {
        key: d.join(" / "),
        sessions: m[0],
        users: m[1],
        newUsers: m[2],
        addToCarts: m[3],
        checkouts: m[4],
        purchases: m[5],
        revenue: Math.round(m[6] * 1000) / 1000,
      };
    });
    return json({ status: "ok", property: propName, rows });
  } catch (e) {
    return json({ status: "error", message: String((e as Error).message).slice(0, 300) });
  }
});
