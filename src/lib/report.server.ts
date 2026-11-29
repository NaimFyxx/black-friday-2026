// Server-only: builds the one-click Black Friday campaign report.
//
// Every section is gathered independently; a section that can't be built
// (missing secret, source not synced yet...) says why instead of breaking the
// report. Sources, all read only:
//   sales      sales by channel: Shopify's own "Total sales" (ShopifyQL via
//              bf-admin, the same numbers as Shopify Analytics) plus the shop
//              till from Odoo (Pulse's pos_sync_days), vs the same number of
//              days right before. Falls back to Pulse's shopify_orders copy.
//   store      new vs returning customers (cohort.server)
//   marketing  Pulse's marketing-influence attribution (mkt_influence_orders,
//              unlocked read-only for the service role on 16 Nov 2026),
//              Odoo Connector orders left out
//   klaviyo    Pulse's klaviyo_campaigns (emails / SMS sent in the period)
//   meta       Meta Ads campaign results via bf-admin (BLACK_FRIDAY_META_TOKEN)
//   site       the Black Friday site's own funnel + Shopify orders by source
//   products   which products were viewed / added to cart / reached checkout
//   summary    plain-English summary by Lovable's AI gateway (via bf-admin)

import { callBfAdmin, callBfFunction } from "./bf-edge.server";
import { CAMPAIGN_END, CAMPAIGN_START } from "./campaign-config";
import { ammanDate, computeCohort, ODOO_CONNECTOR_SOURCE, type Loose } from "./cohort.server";
import { fetchSiteOrders } from "./shopify-admin.server";
import { normalizeSource } from "./source-labels";

/** 1 USD in JOD (the JOD is pegged to the dollar). */
export const USD_TO_JOD = 0.709;
const DAY_MS = 86_400_000;
const n = (v: unknown) => Number(v) || 0;

type Range = { since: string; until: string };
type Section<T> = { status: "ok"; data: T } | { status: "unavailable"; reason: string };

const ok = <T>(data: T): Section<T> => ({ status: "ok", data });
const unavailable = (reason: string): Section<never> => ({ status: "unavailable", reason });
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Amman calendar days covered by [since, until). */
function days(r: Range) {
  return {
    from: ammanDate(r.since),
    to: ammanDate(new Date(new Date(r.until).getTime() - 1).toISOString()),
  };
}

const AMMAN_MS = 3 * 3_600_000;
/** Start (UTC instant) of the Amman calendar day holding `ms`. */
const ammanDayStart = (ms: number) => Math.floor((ms + AMMAN_MS) / DAY_MS) * DAY_MS - AMMAN_MS;
const isAmmanMidnight = (iso: string) => ammanDayStart(Date.parse(iso)) === Date.parse(iso);

/**
 * The part of the requested period that has happened. A period still running
 * (it ends after now) is cut at the start of today, so every number covers
 * whole days and is compared with the same number of whole days before; today
 * so far is shown on its own. A period that starts today is cut at now.
 */
function clampToNow(r: Range, nowMs = Date.now()) {
  const since = Date.parse(r.since);
  const until = Date.parse(r.until);
  if (until <= nowMs) return { range: r, running: false, todayFrom: null as string | null };
  const today = ammanDayStart(nowMs);
  const end = today > since ? today : nowMs;
  return {
    range: { since: r.since, until: new Date(end).toISOString() },
    running: true,
    todayFrom: today > since ? new Date(today).toISOString() : null,
  };
}

function previousOf(r: Range): Range {
  const len = new Date(r.until).getTime() - new Date(r.since).getTime();
  return { since: new Date(new Date(r.since).getTime() - len).toISOString(), until: r.since };
}

// ── Sales by channel (Shopify's own numbers + the shop till from Odoo) ──

type ShopifyChannel = { channel: string; orders: number; revenue: number };
type ChannelGroup = {
  key: "app" | "website" | "staff" | "shopCopies" | "other";
  label: string;
  orders: number;
  revenue: number;
  parts: ShopifyChannel[];
};
export type SalesPeriod = {
  /** Every Shopify sales channel, exactly as Shopify Analytics shows them. */
  shopify: ShopifyChannel[];
  shopifyTotal: { orders: number; revenue: number };
  /** Channels grouped: Mobile app, Website (Lovable + Online Store), Staff
   *  orders (iPhone + Draft), shop till copies (Odoo Connector). */
  groups: ChannelGroup[];
  /** The shop till from Odoo (Retail + Dine-In), per Amman day. */
  pos: { orders: number; revenue: number; days: number; expectedDays: number };
  /** Shopify without the Odoo Connector copies, plus the full shop till. */
  allSales: { orders: number; revenue: number };
};

const GROUP_OF: Array<{ test: RegExp; key: ChannelGroup["key"]; label: string }> = [
  { test: /appmaker|mobile app|^5382175$/i, key: "app", label: "Mobile app" },
  {
    test: /^lovable$|^online store$|^web$|^278891167745$/i,
    key: "website",
    label: "Website (friday.myfyxx.com + myfyxx.com)",
  },
  {
    test: /iphone|android|shopify mobile|draft/i,
    key: "staff",
    label: "Staff orders (Shopify iPhone + draft orders)",
  },
  {
    test: /odoo connector|^179433$/i,
    key: "shopCopies",
    label: "Odoo Connector (copies of shop till sales)",
  },
];
/** Shopify's channel names, in plain words. */
const CHANNEL_NAME: Record<string, string> = {
  "Appmaker.xyz - Mobile app": "Mobile app",
  Lovable: "friday.myfyxx.com (Lovable)",
  "Online Store": "myfyxx.com (Online Store)",
  "Shopify Mobile for iPhone": "Shopify iPhone (staff)",
  "Draft Orders": "Draft orders",
  "Odoo Connector": "Odoo Connector",
};

function groupChannels(rows: ShopifyChannel[]): ChannelGroup[] {
  const groups = new Map<string, ChannelGroup>();
  for (const r of rows) {
    const g = GROUP_OF.find((x) => x.test.test(r.channel)) ?? {
      key: "other" as const,
      label: "Other channels",
    };
    const x = groups.get(g.key) ?? {
      key: g.key,
      label: g.label,
      orders: 0,
      revenue: 0,
      parts: [],
    };
    x.orders += r.orders;
    x.revenue += r.revenue;
    x.parts.push({ ...r, channel: CHANNEL_NAME[r.channel] ?? r.channel });
    groups.set(g.key, x);
  }
  const order = ["app", "website", "staff", "other", "shopCopies"];
  return [...groups.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

/** Shopify Analytics "Total sales" by channel for whole Amman days. */
async function shopifySalesByChannel(r: Range): Promise<ShopifyChannel[]> {
  const d = days(r);
  const res = await callBfFunction<
    | { status: "ok"; rows: Array<{ channel: string; total: number; orders: number }> }
    | { status: "error"; message: string }
  >("bf-sales", { from: d.from, to: d.to });
  if (res.status !== "ok") throw new Error(res.message);
  return res.rows.map((x) => ({ channel: x.channel, orders: x.orders, revenue: x.total }));
}

/** Fallback: Pulse's copy of Shopify orders (by source; iPhone and drafts can't be told apart). */
async function pulseSalesByChannel(client: Loose, r: Range): Promise<ShopifyChannel[]> {
  const NAMES: Record<string, string> = {
    "5382175": "Appmaker.xyz - Mobile app",
    "278891167745": "Lovable",
    web: "Online Store",
    shopify_draft_order: "Draft Orders (incl. Shopify iPhone)",
    [ODOO_CONNECTOR_SOURCE]: "Odoo Connector",
  };
  const m = new Map<string, ShopifyChannel>();
  const PAGE = 1000;
  for (let from = 0; from < 50_000; from += PAGE) {
    const { data, error } = await client
      .from("shopify_orders")
      .select("source_name, revenue_jod")
      .gte("ordered_at", r.since)
      .lt("ordered_at", r.until)
      .is("cancelled_at", null)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const o of (data ?? []) as Array<{ source_name: string | null; revenue_jod: number }>) {
      const name = NAMES[String(o.source_name)] ?? String(o.source_name ?? "Other");
      const x = m.get(name) ?? { channel: name, orders: 0, revenue: 0 };
      x.orders += 1;
      x.revenue += n(o.revenue_jod);
      m.set(name, x);
    }
    if (!data || data.length < PAGE) break;
  }
  return [...m.values()];
}

/** The shop till (Odoo POS, Retail + Dine-In) per Amman day, from Pulse's pos_sync_days. */
async function loadPos(client: Loose, r: Range) {
  const d = days(r);
  const { data, error } = await client
    .from("pos_sync_days")
    .select("day, odoo_orders, odoo_total")
    .gte("day", d.from)
    .lte("day", d.to);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Array<{ odoo_orders: number; odoo_total: number }>;
  return {
    orders: rows.reduce((t, x) => t + n(x.odoo_orders), 0),
    revenue: rows.reduce((t, x) => t + n(x.odoo_total), 0),
    days: rows.length,
    expectedDays: Math.round((Date.parse(d.to) - Date.parse(d.from)) / DAY_MS) + 1,
  };
}

async function salesPeriod(client: Loose, r: Range, useShopifyql: boolean) {
  const [shopify, pos] = await Promise.all([
    useShopifyql ? shopifySalesByChannel(r) : pulseSalesByChannel(client, r),
    loadPos(client, r),
  ]);
  const sum = (xs: ShopifyChannel[]) => ({
    orders: xs.reduce((t, x) => t + x.orders, 0),
    revenue: xs.reduce((t, x) => t + x.revenue, 0),
  });
  const groups = groupChannels(shopify);
  const withoutCopies = sum(shopify.filter((x) => !/odoo connector/i.test(x.channel)));
  return {
    shopify: [...shopify].sort((a, b) => b.revenue - a.revenue),
    shopifyTotal: sum(shopify),
    groups,
    pos,
    allSales: {
      orders: withoutCopies.orders + pos.orders,
      revenue: withoutCopies.revenue + pos.revenue,
    },
  } satisfies SalesPeriod;
}

async function loadSales(client: Loose, now: Range, before: Range, todayFrom: string | null) {
  // Shopify's own numbers work for whole Amman days; otherwise Pulse's copy.
  const whole = [now.since, now.until, before.since].every(isAmmanMidnight);
  let source: "shopify" | "pulse" = whole ? "shopify" : "pulse";
  let current: SalesPeriod;
  let previous: SalesPeriod;
  try {
    [current, previous] = await Promise.all([
      salesPeriod(client, now, source === "shopify"),
      salesPeriod(client, before, source === "shopify"),
    ]);
  } catch (e) {
    if (source !== "shopify") throw e;
    source = "pulse";
    [current, previous] = await Promise.all([
      salesPeriod(client, now, false),
      salesPeriod(client, before, false),
    ]);
  }
  const full = (p: SalesPeriod) => p.pos.days >= p.pos.expectedDays;
  let today: { orders: number; revenue: number } | null = null;
  if (todayFrom) {
    try {
      const rows = await shopifySalesByChannel({
        since: todayFrom,
        until: new Date(Date.parse(todayFrom) + DAY_MS).toISOString(),
      });
      today = {
        orders: rows.reduce((t, x) => t + x.orders, 0),
        revenue: rows.reduce((t, x) => t + x.revenue, 0),
      };
    } catch {
      today = null;
    }
  }
  return {
    source,
    current,
    previous,
    /** Both periods have the shop till for every day: shop numbers can be compared. */
    posComparable: full(current) && full(previous),
    /** Shopify sales today so far (not in the numbers above), when the period is running. */
    today,
  };
}

// ── Marketing influence (Pulse) ───────────────────────────────────────

type InfluenceRow = {
  order_id: string;
  channel: string;
  net_jod: number;
  influenced: boolean;
  main_reason: string | null;
  reasons: string[] | null;
  klaviyo_message: string | null;
  codes_counted: string[] | null;
  code_programmes: string[] | null;
  ga_source: string | null;
  ga_medium: string | null;
  ga_campaign?: string | null;
  visit_source: string | null;
  visit_medium: string | null;
  /** 'paid' = Meta ads, 'organic' = Instagram / Facebook without ads, null = no Meta. */
  meta_kind: string | null;
  /** The shopper did something: clicked an email or push, came with a real
   *  campaign tag or used a marketing code, on a customer channel. */
  influenced_strict: boolean | null;
};

async function loadInfluence(client: Loose, r: Range): Promise<InfluenceRow[]> {
  const d = days(r);
  const out: InfluenceRow[] = [];
  const PAGE = 1000;
  for (let from = 0; from < 50_000; from += PAGE) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (client as any)
      .rpc("mkt_influence_orders", { p_from: d.from, p_to: d.to })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as InfluenceRow[]));
    if (!data || data.length < PAGE) break;
  }
  // POS comes from Odoo; the Odoo Connector orders in Shopify are copies.
  return out.filter((o) => o.channel !== "Odoo Connector");
}

type Bucket = { name: string; orders: number; revenue: number };
function topBuckets(
  rows: InfluenceRow[],
  keyOf: (r: InfluenceRow) => string[] | string | null,
  limit = 10,
): Bucket[] {
  const m = new Map<string, Bucket>();
  for (const r of rows) {
    const k = keyOf(r);
    const keys = Array.isArray(k) ? k : k ? [k] : [];
    for (const name of keys) {
      const b = m.get(name) ?? { name, orders: 0, revenue: 0 };
      b.orders += 1;
      b.revenue += n(r.net_jod);
      m.set(name, b);
    }
  }
  return [...m.values()].sort((a, b) => b.revenue - a.revenue).slice(0, limit);
}

/**
 * The reason an order counts as helped by marketing. A bare email open never
 * qualifies on its own, so when Pulse's main reason is "Klaviyo open" the
 * order is shown under what did qualify it: a tagged link (campaign tag on the
 * visit) or a marketing discount code.
 */
function qualifyingReason(r: InfluenceRow): string {
  const main = r.main_reason ?? "Other";
  if (!/open/i.test(main)) return main;
  const rs = r.reasons ?? [];
  // GA placeholders like "(direct)" or "(not set)" are not campaign tags.
  const realCampaign = !!r.ga_campaign && !r.ga_campaign.trim().startsWith("(");
  if (rs.some((x) => /visit source|marketing source/i.test(x)) || realCampaign) {
    return "Campaign link";
  }
  if (rs.some((x) => /discount code/i.test(x))) return "Marketing discount code";
  return "Campaign link";
}

function influenceSummary(rows: InfluenceRow[]) {
  // "Helped by marketing" = Pulse's influenced_strict (not a bare email open,
  // not staff drafts or the till, not points vouchers).
  const infl = rows.filter((r) => r.influenced_strict === true);
  const anyTrace = rows.filter((r) => r.influenced);
  const sum = (rs: InfluenceRow[]) => rs.reduce((t, r) => t + n(r.net_jod), 0);
  const paid = rows.filter((r) => r.meta_kind === "paid");
  const organic = rows.filter((r) => r.meta_kind === "organic");
  return {
    orders: rows.length,
    revenue: sum(rows),
    influencedOrders: infl.length,
    influencedRevenue: sum(infl),
    /** Any marketing trace at all, bare email opens included (not the headline). */
    anyTraceOrders: anyTrace.length,
    anyTraceRevenue: sum(anyTrace),
    /** Orders that came from Meta ads (Pulse meta_kind = 'paid'). */
    metaPaid: { orders: paid.length, revenue: sum(paid) },
    /** Instagram / Facebook without ads: link in bio, stories, referrals. Never added to paid. */
    metaOrganic: { orders: organic.length, revenue: sum(organic) },
    byReason: topBuckets(infl, qualifyingReason, 12),
    byChannel: topBuckets(rows, (r) => r.channel, 12),
    topKlaviyoMessages: topBuckets(infl, (r) => r.klaviyo_message, 10),
    // Grouped by programme (one-off personal codes like FR-PO15-XXXX roll up),
    // falling back to the code itself when Pulse has no programme for it.
    topCodes: topBuckets(
      infl,
      (r) => {
        const progs = [...new Set((r.code_programmes ?? []).filter(Boolean))];
        return progs.length ? progs : (r.codes_counted ?? []);
      },
      10,
    ),
    topGaSources: topBuckets(
      infl,
      (r) =>
        r.ga_source
          ? `${r.ga_source.toLowerCase()} / ${(r.ga_medium ?? "(none)").toLowerCase()}`
          : null,
      10,
    ),
  };
}

// ── Klaviyo campaigns (Pulse) ─────────────────────────────────────────

async function loadKlaviyo(client: Loose, r: Range) {
  const d = days(r);
  const { data, error } = await client
    .from("klaviyo_campaigns")
    .select(
      "name, sent_on, send_channel, sent, delivered, opened, clicked, open_rate, click_rate, orders, revenue_jod, unsubscribes",
    )
    .gte("sent_on", d.from)
    .lte("sent_on", d.to)
    .order("sent_on", { ascending: true });
  if (error) throw new Error(error.message);
  type KRow = {
    name: string | null;
    sent_on: string | null;
    send_channel: string | null;
    sent: number | null;
    delivered: number | null;
    opened: number | null;
    clicked: number | null;
    open_rate: number | null;
    click_rate: number | null;
    orders: number | null;
    revenue_jod: number | null;
    unsubscribes: number | null;
  };
  const rows = (data ?? []) as KRow[];
  // A rate is "no data" (null) when Klaviyo has no delivered count or no
  // opens/clicks figure yet; a real 0 stays 0.
  const rate = (count: number | null, delivered: number | null, stored: number | null) =>
    delivered && delivered > 0 && count != null
      ? count / delivered
      : stored != null && delivered && delivered > 0
        ? n(stored)
        : null;
  const list = rows.map((c) => ({
    name: String(c.name ?? ""),
    sentOn: String(c.sent_on ?? ""),
    channel: String(c.send_channel ?? ""),
    sent: n(c.sent),
    delivered: c.delivered == null ? null : n(c.delivered),
    opened: c.opened == null ? null : n(c.opened),
    openRate: rate(c.opened, c.delivered, c.open_rate),
    clickRate: rate(c.clicked, c.delivered, c.click_rate),
    orders: n(c.orders),
    revenue: n(c.revenue_jod),
    unsubscribes: n(c.unsubscribes),
  }));
  return {
    campaigns: list,
    totals: {
      sends: list.length,
      recipients: list.reduce((t, c) => t + c.sent, 0),
      orders: list.reduce((t, c) => t + c.orders, 0),
      revenue: list.reduce((t, c) => t + c.revenue, 0),
    },
  };
}

// ── Meta Ads (via bf-admin) ───────────────────────────────────────────

type MetaCampaign = {
  id: string;
  name: string;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  purchase_value: number;
};

async function loadMeta(r: Range) {
  const d = days(r);
  const res = await callBfAdmin<
    | { status: "ok"; currency: string; campaigns: MetaCampaign[] }
    | { status: "not_configured" }
    | { status: "error"; message: string }
  >({ action: "meta", since: d.from, until: d.to });
  if (res.status === "not_configured") {
    throw new Error("Meta key not saved yet (secret BLACK_FRIDAY_META_TOKEN).");
  }
  if (res.status === "error") throw new Error(res.message);
  const toJod = res.currency === "JOD" ? 1 : res.currency === "USD" ? USD_TO_JOD : NaN;
  const camps = res.campaigns.filter((c) => c.spend > 0 || c.purchases > 0);
  const spend = camps.reduce((t, c) => t + c.spend, 0);
  const value = camps.reduce((t, c) => t + c.purchase_value, 0);
  return {
    currency: res.currency,
    spend,
    spendJod: Number.isFinite(toJod) ? spend * toJod : null,
    purchases: camps.reduce((t, c) => t + c.purchases, 0),
    purchaseValue: value,
    purchaseValueJod: Number.isFinite(toJod) ? value * toJod : null,
    clicks: camps.reduce((t, c) => t + c.clicks, 0),
    impressions: camps.reduce((t, c) => t + c.impressions, 0),
    roas: spend > 0 ? value / spend : null,
    campaigns: camps
      .map((c) => ({ ...c, roas: c.spend > 0 ? c.purchase_value / c.spend : null }))
      .sort((a, b) => b.spend - a.spend),
  };
}

// ── The Black Friday site ─────────────────────────────────────────────

async function loadSite(client: Loose, r: Range) {
  const [funnel, shop] = await Promise.all([
    client.rpc("bf_source_funnel", { p_since: r.since, p_until: r.until }),
    fetchSiteOrders(r.since, r.until),
  ]);
  if (funnel.error) throw new Error(funnel.error.message);
  type Row = {
    source: string;
    visits: number;
    carts: number;
    checkouts: number;
    orders: number;
    revenue: number;
    newCustomers: number;
  };
  const rows = new Map<string, Row>();
  const row = (src: string | null, m: string | null, c: string | null) => {
    const s = normalizeSource(src);
    const k = [s ?? "(direct / none)", m, c].filter(Boolean).join(" / ");
    const x = rows.get(k) ?? {
      source: k,
      visits: 0,
      carts: 0,
      checkouts: 0,
      orders: 0,
      revenue: 0,
      newCustomers: 0,
    };
    rows.set(k, x);
    return x;
  };
  type FRow = {
    utm_source: string | null;
    utm_medium: string | null;
    utm_campaign: string | null;
    sessions: number | string;
    cart_sessions: number | string;
    checkout_sessions: number | string;
  };
  for (const f of (funnel.data as FRow[] | null) ?? []) {
    const x = row(f.utm_source, f.utm_medium, f.utm_campaign);
    x.visits += n(f.sessions);
    x.carts += n(f.cart_sessions);
    x.checkouts += n(f.checkout_sessions);
  }
  if (shop.status === "ok") {
    for (const o of shop.orders) {
      if (o.cancelled) continue;
      const x = row(o.utm_source, o.utm_medium, o.utm_campaign);
      x.orders += 1;
      x.revenue += o.total;
      if (o.isFirstOrder) x.newCustomers += 1;
    }
  }
  const list = [...rows.values()].sort((a, b) => b.revenue - a.revenue || b.visits - a.visits);
  const sum = (k: keyof Omit<Row, "source">) => list.reduce((t, x) => t + x[k], 0);
  return {
    totals: {
      visits: sum("visits"),
      carts: sum("carts"),
      checkouts: sum("checkouts"),
      orders: sum("orders"),
      revenue: sum("revenue"),
      newCustomers: sum("newCustomers"),
    },
    sources: list.slice(0, 15),
    ordersNote:
      shop.status === "ok"
        ? null
        : shop.status === "not_configured"
          ? "Shopify orders not connected"
          : `Shopify orders unavailable: ${shop.message}`,
  };
}

// ── Products (from the site's event log) ──────────────────────────────

async function loadProducts(client: Loose, r: Range) {
  type Ev = {
    event: string;
    variant_id: string | null;
    product_title: string | null;
    items: Array<{ variant_id: string; title: string; qty: number }> | null;
  };
  const evs: Ev[] = [];
  const PAGE = 1000;
  for (let from = 0; from < 100_000; from += PAGE) {
    const { data, error } = await client
      .from("bf_events")
      .select("event, variant_id, product_title, items")
      .in("event", ["view_item", "add_to_cart", "begin_checkout"])
      .eq("internal", false) // the team's own visits don't count
      .gte("created_at", r.since)
      .lt("created_at", r.until)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    evs.push(...((data ?? []) as Ev[]));
    if (!data || data.length < PAGE) break;
  }
  type P = { title: string; views: number; carts: number; checkoutUnits: number };
  const m = new Map<string, P>();
  const get = (id: string, title: string) => {
    const p = m.get(id) ?? { title, views: 0, carts: 0, checkoutUnits: 0 };
    if (!p.title && title) p.title = title;
    m.set(id, p);
    return p;
  };
  for (const e of evs) {
    if (e.event === "begin_checkout") {
      for (const i of e.items ?? []) get(i.variant_id, i.title).checkoutUnits += n(i.qty);
    } else if (e.variant_id) {
      const p = get(e.variant_id, e.product_title ?? "");
      if (e.event === "view_item") p.views += 1;
      else p.carts += 1;
    }
  }
  const all = [...m.values()];
  return {
    tracked: all.length > 0,
    mostAdded: [...all].sort((a, b) => b.carts - a.carts || b.views - a.views).slice(0, 10),
    mostViewed: [...all].sort((a, b) => b.views - a.views).slice(0, 10),
    // Popular but not converting: at least 10 views, fewest adds per view.
    viewedNotAdded: all
      .filter((p) => p.views >= 10)
      .map((p) => ({ ...p, addRate: p.carts / p.views }))
      .sort((a, b) => a.addRate - b.addRate)
      .slice(0, 10),
  };
}

// ── The report ────────────────────────────────────────────────────────

async function section<T>(fn: () => Promise<T>): Promise<Section<T>> {
  try {
    return ok(await fn());
  } catch (e) {
    return unavailable(errText(e));
  }
}

type PeriodLike = {
  orders: number;
  revenue: number;
  aov: number;
  customers: number;
  newCustomers: number;
  returningCustomers: number;
  channels: Array<{ channel: string; orders: number; revenue: number }>;
  pos?: { days: number; expectedDays: number } | undefined;
};

type Comparison = {
  likeForLike: boolean;
  basis: string;
  now: number;
  before: number;
  changePct: number | null;
};

type SalesSection = Awaited<ReturnType<typeof loadSales>>;

type ReportCore = {
  isCampaignPeriod: boolean;
  comparison: Comparison | null;
  period: { from: string; to: string; days: number; running: boolean; daysSoFar: number };
  previousPeriod: { from: string; to: string };
  sales: Section<SalesSection>;
  store: Section<{ current: PeriodLike; previous: PeriodLike }>;
  marketing: { now: Section<unknown>; before: Section<unknown> };
  klaviyo: Section<unknown>;
  meta: Section<unknown>;
  site: Section<unknown>;
  products: Section<unknown>;
  notes: string[];
};

const pct = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);

export async function buildCampaignReport(client: Loose, requested: Range, withAi: boolean) {
  // Only the part of the period that has happened; compared with the same
  // number of days right before it.
  const clamp = clampToNow(requested);
  const range = clamp.range;
  const prev = previousOf(range);
  const [sales, store, marketingNow, marketingBefore, klaviyo, meta, site, products] =
    await Promise.all([
      section(() => loadSales(client, range, prev, clamp.todayFrom)),
      section(async () => {
        const c = await computeCohort(client, range);
        if (c.status !== "ok") throw new Error(c.message);
        return c;
      }),
      section(async () => influenceSummary(await loadInfluence(client, range))),
      section(async () => influenceSummary(await loadInfluence(client, prev))),
      section(() => loadKlaviyo(client, range)),
      section(() => loadMeta(range)),
      section(() => loadSite(client, range)),
      section(() => loadProducts(client, range)),
    ]);

  // Total sales: Shopify (without the Odoo Connector copies) + the shop till.
  // If either period is missing shop till days, compare without the shop.
  let comparison: Comparison | null = null;
  if (sales.status === "ok") {
    const { current: c, previous: p, posComparable } = sales.data;
    const now = posComparable ? c.allSales.revenue : c.allSales.revenue - c.pos.revenue;
    const before = posComparable ? p.allSales.revenue : p.allSales.revenue - p.pos.revenue;
    const missing = (x: SalesPeriod) => x.pos.expectedDays - x.pos.days;
    comparison = {
      likeForLike: posComparable,
      basis: posComparable
        ? `all channels: Shopify (without the Odoo Connector copies) plus the shop till from Odoo, ${days(range).from} to ${days(range).to} vs ${days(prev).from} to ${days(prev).to}`
        : `Shopify channels only. The shop till is left out because ${
            missing(c) > 0
              ? `${missing(c)} day(s) of this period are not synced from Odoo yet`
              : `${missing(p)} day(s) of the period before have no shop till data`
          }`,
      now,
      before,
      changePct: pct(now, before),
    };
  }

  const isCampaignPeriod =
    Math.abs(new Date(requested.since).getTime() - new Date(CAMPAIGN_START).getTime()) <
      2 * 3_600_000 &&
    Math.abs(new Date(requested.until).getTime() - new Date(CAMPAIGN_END).getTime()) <
      2 * 3_600_000;

  const fullDays = Math.round(
    (new Date(range.until).getTime() - new Date(range.since).getTime()) / DAY_MS,
  );
  const report = {
    generatedAt: new Date().toISOString(),
    isCampaignPeriod,
    comparison,
    requested: { ...requested, ...days(requested) },
    period: {
      ...range,
      ...days(range),
      days: fullDays,
      running: clamp.running,
      /** Days from the start up to and including today (running periods). */
      daysSoFar: clamp.todayFrom ? fullDays + 1 : fullDays,
    },
    previousPeriod: { ...prev, ...days(prev) },
    sales,
    store,
    marketing: { now: marketingNow, before: marketingBefore },
    klaviyo,
    meta,
    site,
    products,
    notes: [
      `Sales by channel are Shopify's own "Total sales" (as in Shopify Analytics, after discounts, returns and cancellations, with tax). The shop till comes from Odoo (Retail and Dine-In). Shopify's "Odoo Connector" channel holds copies of some till sales, so it is shown but left out of "All Fyxx sales".`,
      "Website = friday.myfyxx.com (Lovable) + myfyxx.com (Online Store). Staff orders = Shopify iPhone + draft orders.",
      `Meta spend is in the ad account's currency; JOD figures use 1 USD = ${USD_TO_JOD} JOD. Paid Meta revenue = orders Pulse marks as coming from Meta ads (sales without tax); organic Instagram and Facebook are shown apart and never added to the paid return.`,
      "Helped by marketing uses Pulse's strict attribution: the shopper clicked an email or push, came with a real campaign tag or used a marketing code, on a customer channel. Bare email opens, staff draft orders, the shop till, receipts and other transactional messages, and Fyxx Rewards points vouchers don't count. Each order is credited to one main reason.",
    ],
  };

  let summary: Section<{ text: string; model: string }> = unavailable("Not requested");
  type AiRes =
    | { status: "ok"; text: string; model: string }
    | { status: "not_configured" }
    | { status: "error"; message: string };
  if (withAi) {
    summary = await section(async () => {
      const res: AiRes = await callBfAdmin<AiRes>({
        action: "ai_summary",
        facts: factsForAi(report),
      });
      if (res.status === "not_configured") throw new Error("Lovable AI key not available");
      if (res.status === "error") throw new Error(res.message);
      return { text: res.text, model: res.model };
    });
  }
  return { ...report, summary };
}

/** Compact, rounded numbers for the AI (no ids, nothing personal). */
function factsForAi(r: ReportCore): Record<string, unknown> {
  const round = (x: unknown): unknown =>
    typeof x === "number"
      ? Math.round(x * 100) / 100
      : Array.isArray(x)
        ? x.map(round)
        : x && typeof x === "object"
          ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, round(v)]))
          : x;
  const sec = <T>(s: Section<T>) =>
    s.status === "ok" ? round(s.data) : { not_available: s.reason };
  const meta = r.meta.status === "ok" ? (r.meta.data as Record<string, unknown>) : null;
  return {
    campaign: "Fyxx Friday (Black Friday 2026), Amman, prices in JOD",
    what_this_period_is: r.isCampaignPeriod
      ? "The Black Friday campaign period itself."
      : "A TEST / normal period, NOT the Black Friday campaign. Do not call it 'the campaign'; describe it as a normal trading period.",
    period: `${r.period.from} to ${r.period.to} (${r.period.days} full days${
      r.period.running ? ", the campaign is still running: these are the days so far" : ""
    })`,
    previous_period_for_comparison: `${r.previousPeriod.from} to ${r.previousPeriod.to} (the same number of days)`,
    sales_comparison_to_use: r.comparison
      ? round(r.comparison)
      : { not_available: "sales missing" },
    channel_changes_vs_before: channelChanges(r),
    new_and_returning_customers:
      r.store.status === "ok"
        ? round({
            now: customersOf(r.store.data.current),
            before: customersOf(r.store.data.previous),
          })
        : { not_available: r.store.reason },
    marketing_influenced_revenue: { now: sec(r.marketing.now), before: sec(r.marketing.before) },
    klaviyo_emails_and_sms:
      r.klaviyo.status === "ok"
        ? (() => {
            const k = r.klaviyo.data as {
              campaigns: Array<Record<string, unknown>>;
              totals: Record<string, unknown>;
            };
            const pctOf = (v: unknown) =>
              typeof v === "number" ? Math.round(v * 10000) / 100 : "no data";
            return {
              what_this_is:
                "Klaviyo's own attribution: orders Klaviyo credits to a message, including orders after an email was only opened. Bigger than 'Helped by marketing' on purpose; do not compare them as if they measured the same thing.",
              totals: round(k.totals),
              campaigns: k.campaigns.map((c) => ({
                name: c["name"],
                sent_on: c["sentOn"],
                channel: c["channel"],
                sent: c["sent"],
                open_rate_percent: pctOf(c["openRate"]),
                click_rate_percent: pctOf(c["clickRate"]),
                orders: c["orders"],
                revenue_jod: round(c["revenue"]),
              })),
            };
          })()
        : { not_available: r.klaviyo.reason },
    meta_ads: (() => {
      const m =
        r.marketing.now.status === "ok"
          ? (r.marketing.now.data as ReturnType<typeof influenceSummary>)
          : null;
      const spendJod = meta ? (meta["spendJod"] as number | null) : null;
      return round({
        spend_jod: spendJod,
        clicks: meta ? meta["clicks"] : null,
        paid_meta_orders: m?.metaPaid.orders ?? null,
        paid_meta_revenue_jod_net: m?.metaPaid.revenue ?? null,
        return_on_paid_meta:
          m && spendJod ? Math.round((m.metaPaid.revenue / spendJod) * 10) / 10 : null,
        organic_instagram_facebook_orders: m?.metaOrganic.orders ?? null,
        organic_instagram_facebook_revenue_jod_net: m?.metaOrganic.revenue ?? null,
        rules:
          "Paid Meta = orders Pulse marks meta_kind 'paid'. Organic Instagram/Facebook is separate and is never added to the paid return. Meta's own purchase count (in Ads Manager) includes people who only saw an ad; do not use it as a return.",
      });
    })(),
    black_friday_site: sec(r.site),
    products_on_site: sec(r.products),
    tracking_status: {
      black_friday_site_launched: siteHasActivity(r),
      product_tracking:
        "ON since 16 Nov 2026 (records every product view, add to cart and checkout on the Black Friday site). Empty product data only means the site had no visitors in this period, NOT that tracking is missing.",
    },
    notes: [
      ...r.notes,
      "For 'total sales up/down vs before' use ONLY sales_comparison_to_use. If its basis says the shop till was left out, do not describe any shop till change.",
      "Website means friday.myfyxx.com and myfyxx.com together. Shoppers moved from myfyxx.com to the Friday site, so never describe either one alone as falling or rising; use the Website figure.",
      "'What worked' may ONLY contain things that went UP vs before or clearly beat the others. A channel or message whose revenue went DOWN (see channel_changes_vs_before) belongs in 'What didn't', even if it is still large.",
      "Never recommend cutting, pausing or dropping a channel, email path or ad based on one period's number. Suggest testing or watching it instead.",
      "Never make a claim that contradicts these notes or the report's footnotes (for example about which days have shop till data).",
      "Klaviyo Path B emails went to subscribers who had not opened in 90 days; their low open rates are real (checked in Klaviyo), not missing data. Quote open and click rates exactly as given in open_rate_percent / click_rate_percent (e.g. 0.49%), never round them to 0%.",
      "Never recommend setting up or enabling tracking that tracking_status says is already ON. If the Black Friday site was not launched in this period, say so in one line and do not treat its zeros as a failure.",
    ],
  };
}

/** Per channel group: sales now vs before and the % change (null when not comparable). */
function channelChanges(r: ReportCore) {
  if (r.sales.status !== "ok") return { not_available: r.sales.reason };
  const { current, previous, posComparable } = r.sales.data;
  const rows: Array<{ channel: string; now: number; before: number | null }> = current.groups
    .filter((g) => g.key !== "shopCopies")
    .map((g) => ({
      channel: g.label,
      now: g.revenue,
      before: previous.groups.find((x) => x.key === g.key)?.revenue ?? 0,
    }));
  rows.push({
    channel: "Shop till (Odoo, Retail + Dine-In)",
    now: current.pos.revenue,
    before: posComparable ? previous.pos.revenue : null,
  });
  return rows.map((x) => ({
    channel: x.channel,
    revenue_jod_now: Math.round(x.now),
    revenue_jod_before: x.before === null ? "not comparable" : Math.round(x.before),
    direction:
      x.before === null
        ? "unknown (not comparable)"
        : x.now > x.before
          ? "UP"
          : x.now < x.before
            ? "DOWN"
            : "flat",
    change_pct: x.before ? Math.round(((x.now - x.before) / x.before) * 100) : null,
  }));
}

function siteHasActivity(r: ReportCore): boolean {
  if (r.site.status !== "ok") return false;
  const t = (r.site.data as { totals?: { visits?: number; orders?: number } }).totals;
  return !!t && ((t.visits ?? 0) > 0 || (t.orders ?? 0) > 0);
}

function customersOf(p: PeriodLike) {
  return {
    customers: p.customers,
    new_customers: p.newCustomers,
    returning_customers: p.returningCustomers,
  };
}

export type CampaignReport = Awaited<ReturnType<typeof buildCampaignReport>>;
