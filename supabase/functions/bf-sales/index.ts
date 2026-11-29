// bf-sales: Shopify's own sales figures for the campaign report (repo
// NaimFyxx/black-friday-2026). READ ONLY.
//
//   { key, from, to } -> { status, rows: [{ channel, total, orders }] }
//       Shopify Analytics "Total sales" and orders by sales channel for whole
//       store-time days (ShopifyQL), from / to as YYYY-MM-DD, both included.
//
// Uses Pulse's Shopify app (SHOPIFY_STORE / SHOPIFY_CLIENT_ID /
// SHOPIFY_CLIENT_SECRET), the same as bf-admin. Only the site's server may
// call it: `key` must match bf_settings.edge_key. Touches no Pulse table.

import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const API_VERSION = "2026-10";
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

let token: { value: string; at: number } | null = null;
async function gql(query: string, variables: Record<string, unknown>) {
  const store = Deno.env.get("SHOPIFY_STORE");
  if (!token || Date.now() - token.at > 30 * 60_000) {
    const r = await fetch(`https://${store}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: Deno.env.get("SHOPIFY_CLIENT_ID"),
        client_secret: Deno.env.get("SHOPIFY_CLIENT_SECRET"),
        grant_type: "client_credentials",
      }),
    });
    const t = (await r.json()).access_token;
    if (!t) throw new Error(`Shopify sign-in failed (${r.status})`);
    token = { value: t, at: Date.now() };
  }
  const res = await fetch(`https://${store}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Shopify-Access-Token": token.value },
    body: JSON.stringify({ query, variables }),
  });
  const j = await res.json();
  if (j.errors) throw new Error(`Shopify: ${JSON.stringify(j.errors).slice(0, 300)}`);
  return j.data;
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
  if (!day.test(String(body.from)) || !day.test(String(body.to))) {
    return json({ error: "Bad range" }, 400);
  }
  try {
    const d = await gql(
      `query bfSales($q: String!) {
        shopifyqlQuery(query: $q) { tableData { columns { name } rows } parseErrors }
      }`,
      {
        q: `FROM sales SHOW total_sales, orders GROUP BY sales_channel SINCE ${body.from} UNTIL ${body.to}`,
      },
    );
    const r = d.shopifyqlQuery;
    if (r?.parseErrors?.length) {
      return json({ status: "error", message: JSON.stringify(r.parseErrors).slice(0, 200) });
    }
    // deno-lint-ignore no-explicit-any
    const rows = (r?.tableData?.rows ?? []).map((x: any) => ({
      channel: String(x.sales_channel ?? ""),
      total: Number(x.total_sales) || 0,
      orders: Number(x.orders) || 0,
    }));
    return json({ status: "ok", rows });
  } catch (e) {
    return json({ status: "error", message: String((e as Error).message).slice(0, 300) });
  }
});
