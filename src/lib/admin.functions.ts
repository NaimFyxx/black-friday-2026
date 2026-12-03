// Admin server functions for the /admin dashboards. Every data function calls
// assertAdmin() first: these are callable over HTTP, so hiding the UI is not
// enough. Reads use the service-role client (the bf_* tables have no public
// policies).
//
// Pages degrade gracefully: if a table / function hasn't been created yet, or
// a secret is missing, the result says so ("setup") instead of throwing.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { CAMPAIGN_END, CAMPAIGN_START } from "@/lib/campaign-config";
import { normalizeSource } from "@/lib/source-labels";
import type { CampaignReport } from "@/lib/report.server";

// ── Auth ──────────────────────────────────────────────────────────────

export const adminSignIn = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ password: z.string().min(1).max(200) }).parse(d))
  .handler(async ({ data }) => {
    const { signIn } = await import("./admin-session.server");
    return { result: await signIn(data.password) };
  });

export const adminSignOut = createServerFn({ method: "POST" }).handler(async () => {
  const { signOut } = await import("./admin-session.server");
  await signOut();
  return { ok: true };
});

export const checkAdminAccess = createServerFn({ method: "GET" }).handler(async () => {
  const { isAdminAndRenew } = await import("./admin-session.server");
  return { isAdmin: await isAdminAndRenew() };
});

// ── Tracking switches (/admin → Tracking) ─────────────────────────────

export const getTrackingSettings = createServerFn({ method: "GET" }).handler(async () => {
  const { assertAdmin } = await import("./admin-session.server");
  await assertAdmin();
  const { getSiteTracking, isDeviceExcluded } = await import("./tracking-settings.server");
  const site = await getSiteTracking(true);
  return { siteEnabled: site.enabled, siteSetup: site.setup, deviceExcluded: isDeviceExcluded() };
});

export const updateSiteTracking = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ enabled: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { setSiteTracking } = await import("./tracking-settings.server");
    await setSiteTracking(data.enabled);
    return { ok: true };
  });

export const updateDeviceTracking = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ excluded: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { setDeviceExcluded } = await import("./tracking-settings.server");
    setDeviceExcluded(data.excluded);
    return { ok: true };
  });

// ── Shared ────────────────────────────────────────────────────────────

const MAX_RANGE_DAYS = 120;
const DAY_MS = 86_400_000;

const RangeInput = z
  .object({
    since: z.string().datetime({ offset: true }),
    until: z.string().datetime({ offset: true }),
  })
  .partial()
  .optional()
  .transform((r) => {
    const since = new Date(r?.since ?? CAMPAIGN_START);
    const until = new Date(r?.until ?? CAMPAIGN_END);
    if (!(since < until)) throw new Error("Invalid range");
    if (until.getTime() - since.getTime() > MAX_RANGE_DAYS * DAY_MS)
      throw new Error("Range too long");
    return { since: since.toISOString(), until: until.toISOString() };
  });

type Loose = {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (t: string) => any;
};

async function db(): Promise<Loose> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as Loose;
}

/** True when Postgres/PostgREST says the table or function does not exist. */
function isMissing(err: { message: string; code?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === "42P01" ||
    err.code === "42883" ||
    err.code === "PGRST202" ||
    err.code === "PGRST205" ||
    /does not exist|could not find/i.test(err.message)
  );
}

const n = (v: unknown) => Number(v) || 0;
const key = (...parts: Array<string | null | undefined>) =>
  parts.map((p) => p ?? "").join("\u0001");

// ── Sources breakdown ─────────────────────────────────────────────────

export type SourceRow = {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  sessions: number;
  product_views: number;
  cart_sessions: number;
  checkout_sessions: number;
  orders: number;
  revenue: number;
  new_customers: number;
};

export const getSources = createServerFn({ method: "GET" })
  .validator((d: unknown) => RangeInput.parse(d))
  .handler(async ({ data: range }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { fetchSiteOrders } = await import("./shopify-admin.server");

    const client = await db();
    const [funnel, shop] = await Promise.all([
      client.rpc("bf_source_funnel", { p_since: range.since, p_until: range.until }),
      fetchSiteOrders(range.since, range.until),
    ]);

    const rows = new Map<string, SourceRow>();
    const row = (src: string | null, m: string | null, c: string | null) => {
      const s = normalizeSource(src);
      const k = key(s, m, c);
      let r = rows.get(k);
      if (!r) {
        r = {
          utm_source: s,
          utm_medium: m,
          utm_campaign: c,
          sessions: 0,
          product_views: 0,
          cart_sessions: 0,
          checkout_sessions: 0,
          orders: 0,
          revenue: 0,
          new_customers: 0,
        };
        rows.set(k, r);
      }
      return r;
    };

    const eventsMissing = isMissing(funnel.error);
    type FunnelRow = {
      utm_source: string | null;
      utm_medium: string | null;
      utm_campaign: string | null;
      sessions: number | string;
      product_views: number | string;
      cart_sessions: number | string;
      checkout_sessions: number | string;
    };
    for (const f of (funnel.data as FunnelRow[] | null) ?? []) {
      const r = row(f.utm_source ?? null, f.utm_medium ?? null, f.utm_campaign ?? null);
      r.sessions += n(f.sessions);
      r.product_views += n(f.product_views);
      r.cart_sessions += n(f.cart_sessions);
      r.checkout_sessions += n(f.checkout_sessions);
    }

    let currency = "JOD";
    if (shop.status === "ok") {
      for (const o of shop.orders) {
        if (o.cancelled) continue;
        currency = o.currency;
        const r = row(o.utm_source, o.utm_medium, o.utm_campaign);
        r.orders += 1;
        r.revenue += o.total;
        if (o.isFirstOrder) r.new_customers += 1;
      }
    }

    // Test links (bf_settings.test_utm_sources) are left out.
    const tests = await client
      .from("bf_settings")
      .select("value")
      .eq("key", "test_utm_sources")
      .maybeSingle();
    const testSources = new Set(
      (Array.isArray(tests.data?.value) ? (tests.data.value as unknown[]) : []).map((v) =>
        String(v).toLowerCase(),
      ),
    );
    const list = [...rows.values()]
      .filter((r) => !testSources.has((r.utm_source ?? "").toLowerCase()))
      .sort((a, b) => b.revenue - a.revenue || b.sessions - a.sessions);
    const totals = list.reduce(
      (t, r) => {
        t.sessions += r.sessions;
        t.product_views += r.product_views;
        t.cart_sessions += r.cart_sessions;
        t.checkout_sessions += r.checkout_sessions;
        t.orders += r.orders;
        t.revenue += r.revenue;
        t.new_customers += r.new_customers;
        return t;
      },
      {
        sessions: 0,
        product_views: 0,
        cart_sessions: 0,
        checkout_sessions: 0,
        orders: 0,
        revenue: 0,
        new_customers: 0,
      },
    );

    return {
      range,
      currency,
      rows: list,
      totals,
      setup: {
        events: eventsMissing ? "missing" : funnel.error ? "error" : "ok",
        eventsError: !eventsMissing && funnel.error ? funnel.error.message : null,
        shopify: shop.status,
        shopifyError: shop.status === "error" ? shop.message : null,
      },
    };
  });

// ── Activity over time ────────────────────────────────────────────────

export type ActivityDay = {
  day: string; // YYYY-MM-DD (Amman)
  visits: number;
  product_views: number;
  carts: number;
  checkouts: number;
  orders: number;
  revenue: number;
};

export const getActivity = createServerFn({ method: "GET" })
  .validator((d: unknown) => RangeInput.parse(d))
  .handler(async ({ data: range }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { fetchSiteOrders } = await import("./shopify-admin.server");

    const client = await db();
    const [daily, shop] = await Promise.all([
      client.rpc("bf_activity_daily", { p_since: range.since, p_until: range.until }),
      fetchSiteOrders(range.since, range.until),
    ]);

    // Pre-fill every day so the chart has no gaps.
    const days = new Map<string, ActivityDay>();
    const ammanDay = (iso: string) =>
      new Date(new Date(iso).getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
    for (
      let t = new Date(range.since).getTime();
      t < new Date(range.until).getTime();
      t += DAY_MS
    ) {
      const d = ammanDay(new Date(t).toISOString());
      days.set(d, {
        day: d,
        visits: 0,
        product_views: 0,
        carts: 0,
        checkouts: 0,
        orders: 0,
        revenue: 0,
      });
    }
    const get = (d: string) => {
      let r = days.get(d);
      if (!r) {
        r = { day: d, visits: 0, product_views: 0, carts: 0, checkouts: 0, orders: 0, revenue: 0 };
        days.set(d, r);
      }
      return r;
    };

    type DailyRow = {
      day: string;
      visits: number | string;
      product_views: number | string;
      carts: number | string;
      checkouts: number | string;
    };
    for (const r of (daily.data as DailyRow[] | null) ?? []) {
      const d = get(String(r.day).slice(0, 10));
      d.visits = n(r.visits);
      d.product_views = n(r.product_views);
      d.carts = n(r.carts);
      d.checkouts = n(r.checkouts);
    }
    let currency = "JOD";
    if (shop.status === "ok") {
      for (const o of shop.orders) {
        if (o.cancelled) continue;
        currency = o.currency;
        const d = get(ammanDay(o.createdAt));
        d.orders += 1;
        d.revenue += o.total;
      }
    }

    const eventsMissing = isMissing(daily.error);
    return {
      range,
      currency,
      days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
      setup: {
        events: eventsMissing ? "missing" : daily.error ? "error" : "ok",
        eventsError: !eventsMissing && daily.error ? daily.error.message : null,
        shopify: shop.status,
        shopifyError: shop.status === "error" ? shop.message : null,
      },
    };
  });

// ── Error log ─────────────────────────────────────────────────────────

export type ErrorRow = {
  id: string;
  created_at: string;
  area: string;
  message: string;
  path: string | null;
  user_agent: string | null;
};

export const getErrorLog = createServerFn({ method: "GET" }).handler(async () => {
  const { assertAdmin } = await import("./admin-session.server");
  await assertAdmin();
  const client = await db();

  const recent = await client
    .from("bf_error_log")
    .select("id, created_at, area, message, path, user_agent")
    // Outlook / Defender link scanners, not visitors.
    .not("message", "like", "Object Not Found Matching Id:%")
    .order("created_at", { ascending: false })
    .limit(100);
  if (isMissing(recent.error))
    return { setup: "missing" as const, rows: [], summary: [], total24h: 0, total7d: 0 };

  const since7d = new Date(Date.now() - 7 * DAY_MS).toISOString();
  const since24h = Date.now() - DAY_MS;
  const week = await client
    .from("bf_error_log")
    .select("area, created_at")
    .not("message", "like", "Object Not Found Matching Id:%")
    .gte("created_at", since7d)
    .limit(5000);

  const byArea = new Map<string, { area: string; count_24h: number; count_7d: number }>();
  for (const r of (week.data as Array<{ area: string; created_at: string }> | null) ?? []) {
    const a = byArea.get(r.area) ?? { area: r.area, count_24h: 0, count_7d: 0 };
    a.count_7d += 1;
    if (new Date(r.created_at).getTime() >= since24h) a.count_24h += 1;
    byArea.set(r.area, a);
  }
  const summary = [...byArea.values()].sort((a, b) => b.count_7d - a.count_7d);

  return {
    setup: "ok" as const,
    rows: (recent.data ?? []) as ErrorRow[],
    summary,
    total24h: summary.reduce((t, a) => t + a.count_24h, 0),
    total7d: summary.reduce((t, a) => t + a.count_7d, 0),
  };
});

export const getCohort = createServerFn({ method: "GET" })
  .validator((d: unknown) => RangeInput.parse(d))
  .handler(async ({ data: range }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { computeCohort } = await import("./cohort.server");
    return computeCohort(await db(), range);
  });

// ── Campaign report (/admin/report) ───────────────────────────────────

export const generateCampaignReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => {
    const o = (d ?? {}) as { since?: string; until?: string; withAi?: boolean };
    const range = RangeInput.parse(
      o.since || o.until ? { since: o.since, until: o.until } : undefined,
    );
    return { range, withAi: o.withAi !== false };
  })
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { buildCampaignReport } = await import("./report.server");
    return buildCampaignReport(await db(), data.range, data.withAi);
  });

// ── Saved reports (bf_reports) ────────────────────────────────────────

export type SavedReportMeta = {
  id: string;
  created_at: string;
  title: string;
  period_from: string;
  period_to: string;
  is_campaign: boolean;
};

export const saveCampaignReport = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ title: z.string().trim().min(1).max(200), report: z.record(z.unknown()) }).parse(d),
  )
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const r = data.report as {
      period?: { from?: string; to?: string };
      isCampaignPeriod?: boolean;
    };
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!r.period?.from || !r.period?.to || !day.test(r.period.from) || !day.test(r.period.to)) {
      throw new Error("Not a report");
    }
    if (JSON.stringify(data.report).length > 2_000_000) throw new Error("Report too large");
    const { data: row, error } = await (
      await db()
    )
      .from("bf_reports")
      .insert({
        title: data.title,
        period_from: r.period.from,
        period_to: r.period.to,
        is_campaign: r.isCampaignPeriod === true,
        report: data.report,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: (row as { id: string }).id };
  });

export const listSavedReports = createServerFn({ method: "GET" }).handler(async () => {
  const { assertAdmin } = await import("./admin-session.server");
  await assertAdmin();
  const { data, error } = await (
    await db()
  )
    .from("bf_reports")
    .select("id, created_at, title, period_from, period_to, is_campaign")
    .order("created_at", { ascending: false })
    .limit(50);
  if (isMissing(error)) return { setup: "missing" as const, reports: [] as SavedReportMeta[] };
  if (error) throw new Error(error.message);
  return { setup: "ok" as const, reports: (data ?? []) as SavedReportMeta[] };
});

export const getSavedReport = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { data: row, error } = await (
      await db()
    )
      .from("bf_reports")
      .select("id, created_at, title, report")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("Report not found");
    return row as unknown as {
      id: string;
      created_at: string;
      title: string;
      report: CampaignReport;
    };
  });

export const deleteSavedReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { error } = await (await db()).from("bf_reports").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ── Most added to cart ────────────────────────────────────────────────

export type TopAddedRow = {
  product: string;
  handle: string | null;
  adds: number;
  people: number;
  value: number;
  /** quantity x regular price (higher of price and compare-at): stays full after the sale starts */
  value_full: number;
  top_source: string | null;
  top_source_adds: number;
};

/** Products by add-to-carts (bf_events), "today" (Amman) or since launch.
 *  Test visits (bf_settings.test_utm_sources: claude-qa, test) are left out. */
export const getTopAdded = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({ range: z.enum(["today", "launch"]) }).parse(d))
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const now = new Date();
    // Amman is UTC+3 all year: today's 00:00 there.
    const amman = new Date(now.getTime() + 3 * 3_600_000);
    const todayStart = new Date(
      Date.UTC(amman.getUTCFullYear(), amman.getUTCMonth(), amman.getUTCDate()) - 3 * 3_600_000,
    );
    const since = data.range === "today" ? todayStart : new Date(CAMPAIGN_START);
    const client = await db();
    const { data: rows, error } = await client.rpc("bf_top_added", {
      p_since: since.toISOString(),
      p_until: new Date(now.getTime() + 60_000).toISOString(),
    });
    if (error) throw new Error(error.message);
    const { data: tot, error: totErr } = await client.rpc("bf_cart_value_totals", {
      p_since: since.toISOString(),
      p_until: new Date(now.getTime() + 60_000).toISOString(),
    });
    if (totErr) throw new Error(totErr.message);
    const t = (tot ?? {}) as {
      value?: unknown;
      value_full?: unknown;
      adds?: unknown;
      people?: unknown;
    };
    return {
      since: since.toISOString(),
      totals: {
        value: n(t.value),
        valueFull: n(t.value_full),
        adds: n(t.adds),
        people: n(t.people),
      },
      rows: ((rows as TopAddedRow[] | null) ?? []).map((r) => ({
        ...r,
        adds: n(r.adds),
        people: n(r.people),
        value: n(r.value),
        value_full: n(r.value_full),
        top_source_adds: n(r.top_source_adds),
      })),
    };
  });

// ── What goes out: leaving for myfyxx.com / the app ────────────────────

export type OutboundRow = { destination: string; link: string; clicks: number; people: number };
export type AfterVisitRow = {
  source: string | null;
  medium: string | null;
  orders: number;
  revenue: number;
  new_customers: number;
};

/** Clicks out (bf_events) and myfyxx.com website orders by Friday visitors. */
export const getLeaving = createServerFn({ method: "GET" })
  .validator((d: unknown) => RangeInput.parse(d))
  .handler(async ({ data: range }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { fetchSiteOrders } = await import("./shopify-admin.server");
    const client = await db();
    const [out, shop] = await Promise.all([
      client.rpc("bf_outbound", { p_since: range.since, p_until: range.until }),
      fetchSiteOrders(range.since, range.until),
    ]);
    if (out.error && !isMissing(out.error)) throw new Error(out.error.message);
    const clicks = ((out.data as OutboundRow[] | null) ?? []).map((r) => ({
      ...r,
      clicks: n(r.clicks),
      people: n(r.people),
    }));
    const bySource = new Map<string, AfterVisitRow>();
    let orders = 0;
    let revenue = 0;
    let currency = "JOD";
    if (shop.status === "ok") {
      for (const o of shop.afterVisit ?? []) {
        if (o.cancelled) continue;
        currency = o.currency || currency;
        orders += 1;
        revenue += o.total;
        const k = key(o.source, o.medium);
        const r = bySource.get(k) ?? {
          source: o.source,
          medium: o.medium,
          orders: 0,
          revenue: 0,
          new_customers: 0,
        };
        r.orders += 1;
        r.revenue += o.total;
        if (o.isFirstOrder) r.new_customers += 1;
        bySource.set(k, r);
      }
    }
    return {
      clicks,
      websiteClicks: clicks
        .filter((c) => c.destination === "website")
        .reduce((t, c) => t + c.clicks, 0),
      appClicks: clicks.filter((c) => c.destination === "app").reduce((t, c) => t + c.clicks, 0),
      orders,
      revenue: Math.round(revenue * 1000) / 1000,
      currency,
      bySource: [...bySource.values()].sort((a, b) => b.revenue - a.revenue),
      shopify: shop.status,
    };
  });

// ── Sales forecast (box above "Most added to cart") ────────────────────

/**
 * Orders and sales, plus margin the way Zeid's sale sheet works it out: price
 * without the 16% sales tax minus cost, on items with a known cost. Totals
 * only: no product cost ever reaches the browser.
 */
export type Bucket = {
  orders: number;
  total: number;
  /** Margin in JOD (items with a known cost). */
  margin: number;
  /** Those items' sales without the 16% tax: margin % = margin / costedNet. */
  costedNet: number;
  /** Sales of items with no known cost (left out of the margin). */
  uncosted: number;
  /** Gift card sales (left out of the margin). */
  giftCards: number;
  /** Orders by signed-in Fyxx Rewards members (from 27 Nov 2026). */
  memberOrders: number;
  memberTotal: number;
  /** Orders that were the customer's first ever order. */
  newCustomers: number;
  /** Orders that got a free gift and the gifts' cost (already taken off margin). */
  giftOrders: number;
  giftCost: number;
  /** Orders with no customer attached (new or returning unknown). */
  noCustomer: number;
};
export type Channels = {
  website: Bucket;
  app: Bucket;
  inStore: Bucket;
  staff: Bucket;
  other: Bucket;
  /** Part of website: orders on the Fyxx Friday site (from 27 Nov 2026). */
  fridaySite: Bucket;
  /** Odoo POS "Dine-In" till (from 2026; in-store is the "Retail" till). */
  dineIn: Bucket;
};
export type DaySales = Bucket & { channels: Channels };
export type HourCount = { orders: number; total: number };
export type ItemRow = { name: string; category: string; qty: number; sales: number };
export type ItemsSold = { byCategory: ItemRow[]; top: ItemRow[] };
function toItems(raw: unknown): ItemsSold | null {
  const r = raw as { byCategory?: unknown; top?: unknown } | undefined;
  if (!r || !Array.isArray(r.byCategory) || !Array.isArray(r.top)) return null;
  const row = (x: unknown): ItemRow => {
    const o = (x ?? {}) as Record<string, unknown>;
    return {
      name: String(o["name"] ?? ""),
      category: String(o["category"] ?? ""),
      qty: n(o["qty"]),
      sales: n(o["sales"]),
    };
  };
  return { byCategory: r.byCategory.map(row), top: r.top.map(row) };
}
function toHours(raw: unknown): HourCount[] | null {
  if (!Array.isArray(raw) || raw.length !== 24) return null;
  return raw.map((h) => {
    const r = (h ?? {}) as Record<string, unknown>;
    return { orders: n(r["orders"]), total: n(r["total"]) };
  });
}
export type CustomerRow = { order: string; channel: string; days: number; total: number };
/** Customers section (online buyers: website, app, staff orders; the shop by order). */
export type CustomersDay = {
  buyers: number;
  newBuyers: number;
  returningBuyers: number;
  newTotal: number;
  returningTotal: number;
  moreThanOneOrder: number;
  newByAccountAge: {
    createdToday: number;
    under30Days: number;
    under1Year: number;
    over1Year: number;
  };
  returningByGap: {
    under3Months: number;
    under1Year: number;
    over1Year: number;
    sameDayOnly: number;
  };
  created: number | null;
  createdBought: number;
  sleepers: CustomerRow[];
  comebacks: CustomerRow[];
  inStore: {
    orders: number;
    newCustomers: number;
    noCustomer: number;
    noCustomerTotal: number;
  } | null;
  /** Online orders with no real customer (walk-in placeholder or none). */
  noCustomer: { orders: number; total: number } | null;
  /** Orders on staff accounts (employees): not walk-ins, not customers. */
  staffAccounts: { orders: number; total: number } | null;
  /** New (first order), retained (ordered in the last 6 months), reactivated (6+ months away). */
  types: Record<"new" | "retained" | "reactivated", { buyers: number; total: number }> | null;
};
function toCustomers(raw: unknown): CustomersDay | null {
  const r = raw as Record<string, unknown> | undefined;
  if (!r || typeof r !== "object" || !("buyers" in r)) return null;
  const obj = (x: unknown) => (x ?? {}) as Record<string, unknown>;
  const a = obj(r["newByAccountAge"]);
  const g = obj(r["returningByGap"]);
  const rows = (x: unknown, key: string): CustomerRow[] =>
    (Array.isArray(x) ? x : []).map((v) => {
      const o = obj(v);
      return {
        order: String(o["order"] ?? ""),
        channel: String(o["channel"] ?? ""),
        days: n(o[key]),
        total: n(o["total"]),
      };
    });
  const st = r["inStore"] ? obj(r["inStore"]) : null;
  return {
    buyers: n(r["buyers"]),
    newBuyers: n(r["newBuyers"]),
    returningBuyers: n(r["returningBuyers"]),
    newTotal: n(r["newTotal"]),
    returningTotal: n(r["returningTotal"]),
    moreThanOneOrder: n(r["moreThanOneOrder"]),
    newByAccountAge: {
      createdToday: n(a["createdToday"]),
      under30Days: n(a["under30Days"]),
      under1Year: n(a["under1Year"]),
      over1Year: n(a["over1Year"]),
    },
    returningByGap: {
      under3Months: n(g["under3Months"]),
      under1Year: n(g["under1Year"]),
      over1Year: n(g["over1Year"]),
      sameDayOnly: n(g["sameDayOnly"]),
    },
    created: r["created"] === null || r["created"] === undefined ? null : n(r["created"]),
    createdBought: n(r["createdBought"]),
    sleepers: rows(r["sleepers"], "accountDays"),
    comebacks: rows(r["comebacks"], "awayDays"),
    inStore: st
      ? {
          orders: n(st["orders"]),
          newCustomers: n(st["newCustomers"]),
          noCustomer: n(st["noCustomer"]),
          noCustomerTotal: n(st["noCustomerTotal"]),
        }
      : null,
    types: r["types"]
      ? (() => {
          const t = obj(r["types"]);
          const one = (k: string) => ({
            buyers: n(obj(t[k])["buyers"]),
            total: n(obj(t[k])["total"]),
          });
          return { new: one("new"), retained: one("retained"), reactivated: one("reactivated") };
        })()
      : null,
    staffAccounts: r["staffAccounts"]
      ? {
          orders: n(obj(r["staffAccounts"])["orders"]),
          total: n(obj(r["staffAccounts"])["total"]),
        }
      : null,
    noCustomer: r["noCustomer"]
      ? { orders: n(obj(r["noCustomer"])["orders"]), total: n(obj(r["noCustomer"])["total"]) }
      : null,
  };
}
/** The Fyxx Friday 2026 price run (bf_price_snapshot.apply_run_id). */
const SALE_PRICE_RUN = "apply-2026-11-27";

/**
 * Which item categories were part of Fyxx Friday: the Shopify product types
 * in the sale's price run (bf_sale_categories), plus the product-type prefixes
 * of the sale's own categories (Bundles were already discounted, so they are
 * not in the price run). Shop items carry Odoo category names ("Accessory",
 * "Liqueur"), so the match ignores case and a plural "s", and a short name
 * also matches a type that ends with it ("Accessory" -> "Bar Accessory").
 * Returns null (show everything) if the list can't be read.
 */
async function saleCategoryFilter(
  client: Loose,
  mapping: unknown,
): Promise<((category: string) => boolean) | null> {
  const { data, error } = await client.rpc("bf_sale_categories", { p_run: SALE_PRICE_RUN });
  if (error || !Array.isArray(data) || data.length === 0) return null;
  const norm = (x: string) => x.trim().toLowerCase().replace(/s$/, "");
  const types = (data as unknown[]).map((x) => norm(String(x)));
  const prefixes = (Array.isArray(mapping) ? mapping : []).flatMap((m) => {
    const p = (m as Record<string, unknown>)["product_type_prefixes"];
    return Array.isArray(p) ? p.map((x) => String(x).trim().toLowerCase()) : [];
  });
  return (category: string) => {
    const c = norm(category);
    if (!c) return false;
    if (prefixes.some((p) => p && category.trim().toLowerCase().startsWith(p))) return true;
    return types.some((t) => t === c || t.endsWith(` ${c}`));
  };
}

function onlySaleItems(
  items: ItemsSold | null,
  inSale: ((category: string) => boolean) | null,
): ItemsSold | null {
  if (!items || !inSale) return items;
  return {
    byCategory: items.byCategory.filter((r) => inSale(r.name)),
    top: items.top.filter((r) => inSale(r.category)).slice(0, 15),
  };
}

export type SalesForecast = {
  mode: "before" | "friday" | "after";
  now: string;
  dayStart: string;
  lastYear: (DaySales & { day: string }) | null;
  carts: {
    value: number;
    carts: number;
    units: number;
    rates: number[];
    margin: number;
    costedNet: number;
    uncosted: number;
  } | null;
  thisYear: DaySales | null;
  thisYearError: string | null;
  pace: number | null;
  tooEarlyBefore: number;
  /** Shopify orders cancelled (not counted), changed after placing, and tips (not counted). */
  changes: {
    cancelled: { orders: number; total: number };
    edited: { orders: number; change: number };
    tips: number;
  } | null;
  saleStart: string;
  /** Items sold (Retail, no Dine-In): by category and best sellers, today and last year. */
  items: { thisYear: ItemsSold | null; lastYear: ItemsSold | null };
  /** Customers: new vs returning, accounts created, today and last year. */
  customers: { thisYear: CustomersDay | null; lastYear: CustomersDay | null };
  /** Marketing costs for this year's Fyxx Friday (bf_settings.forecast_costs). */
  costs: { metaAds: number; flyers: number } | null;
  /** Orders and sales per Amman hour (0 to 23): today and last year's Fyxx Friday. */
  hours: { thisYear: HourCount[] | null; lastYear: HourCount[] | null };
  /** Best Black Friday so far (bf_settings.forecast_record), e.g. 29 Nov 2024. */
  record: { day: string; label: string; total: number; orders: number } | null;
};

const emptyBucket = (): Bucket => toBucket({});
function toBucket(raw: unknown): Bucket {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    orders: n(r["orders"]),
    total: n(r["total"]),
    margin: n(r["margin"]),
    costedNet: n(r["costedNet"]),
    uncosted: n(r["uncosted"]),
    giftCards: n(r["giftCards"]),
    memberOrders: n(r["memberOrders"]),
    memberTotal: n(r["memberTotal"]),
    newCustomers: n(r["newCustomers"]),
    giftOrders: n(r["giftOrders"]),
    giftCost: n(r["giftCost"]),
    noCustomer: n(r["noCustomer"]),
  };
}
function toChannels(raw: unknown): Channels {
  const r = (raw ?? {}) as Partial<Record<keyof Channels, unknown>>;
  const b = (k: keyof Channels): Bucket => (r[k] ? toBucket(r[k]) : emptyBucket());
  return {
    website: b("website"),
    app: b("app"),
    inStore: b("inStore"),
    staff: b("staff"),
    other: b("other"),
    fridaySite: b("fridaySite"),
    dineIn: b("dineIn"),
  };
}

/**
 * Before the sale: cart value at Friday prices (bf_cart_forecast). From the
 * sale day: Shopify orders since 00:00 Amman that day, every channel, via
 * bf-admin day_sales, compared with last year's Fyxx Friday (whole day, same
 * method, bf_settings.forecast_last_year), plus the pace by midnight. Totals
 * only: no prices or cost.
 */
export const getSalesForecast = createServerFn({ method: "GET" }).handler(
  async (): Promise<SalesForecast> => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { ammanHour, paceByMidnight } = await import("./forecast");
    const client = await db();
    const keys = [
      "sale_start",
      "sale_end",
      "forecast_last_year",
      "forecast_too_early_before_hour",
      "forecast_buy_rates",
      "forecast_record",
      "forecast_costs",
      "category_mapping",
    ];
    const { data: rows, error } = await client
      .from("bf_settings")
      .select("key, value")
      .in("key", keys);
    if (error) throw new Error(error.message);
    const cfg = new Map<string, unknown>(
      ((rows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value]),
    );
    const saleStart = new Date(String(cfg.get("sale_start") ?? "2026-11-27T10:00:00+03:00"));
    const saleEnd = new Date(String(cfg.get("sale_end") ?? "2026-11-28T00:00:00+03:00"));
    // 00:00 Amman (UTC+3) on the sale day.
    const a = new Date(saleStart.getTime() + 3 * 3_600_000);
    const dayStart = new Date(
      Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate()) - 3 * 3_600_000,
    );
    const tooEarlyBefore = n(cfg.get("forecast_too_early_before_hour")) || 13;
    const rates = Array.isArray(cfg.get("forecast_buy_rates"))
      ? (cfg.get("forecast_buy_rates") as unknown[]).map(n).filter((r) => r > 0 && r <= 1)
      : [0.2, 0.35, 0.5];
    const ly = cfg.get("forecast_last_year") as
      | {
          day?: unknown;
          orders?: unknown;
          total?: unknown;
          channels?: unknown;
          share_by_hour?: Record<string, number>;
        }
      | undefined;
    const lastYear = ly
      ? { day: String(ly.day ?? ""), ...toBucket(ly), channels: toChannels(ly.channels) }
      : null;

    const now = new Date();
    const mode = now < saleStart ? "before" : now < saleEnd ? "friday" : "after";

    let carts: SalesForecast["carts"] = null;
    if (mode === "before") {
      const { data: c, error: cErr } = await client.rpc("bf_cart_forecast");
      if (cErr) throw new Error(cErr.message);
      const v = (c ?? {}) as Record<string, unknown>;
      carts = {
        value: n(v["value"]),
        carts: n(v["carts"]),
        units: n(v["units"]),
        rates,
        margin: n(v["margin"]),
        costedNet: n(v["costed_net"]),
        uncosted: n(v["uncosted"]),
      };
    }

    let thisYear: DaySales | null = null;
    let thisYearHours: HourCount[] | null = null;
    let changes: SalesForecast["changes"] = null;
    let thisYearItems: ItemsSold | null = null;
    let thisYearCustomers: CustomersDay | null = null;
    let thisYearError: string | null = null;
    let pace: number | null = null;
    if (mode !== "before") {
      const { callBfAdmin } = await import("./bf-edge.server");
      const until = mode === "friday" ? new Date(now.getTime() + 60_000) : saleEnd;
      try {
        const r = await callBfAdmin<{
          status: string;
          message?: string;
          channels?: unknown;
          [k: string]: unknown;
        }>({ action: "day_sales", since: dayStart.toISOString(), until: until.toISOString() });
        if (r.status === "ok") {
          thisYear = { ...toBucket(r), channels: toChannels(r.channels) };
          thisYearHours = toHours(r["byHour"]);
          thisYearItems = toItems(r["items"]);
          thisYearCustomers = toCustomers(r["customers"]);
          const c = (r["cancelled"] ?? {}) as Record<string, unknown>;
          const e = (r["edited"] ?? {}) as Record<string, unknown>;
          changes = {
            cancelled: { orders: n(c["orders"]), total: n(c["total"]) },
            edited: { orders: n(e["orders"]), change: n(e["change"]) },
            tips: n(r["tips"]),
          };
          if (mode === "friday" && ly?.share_by_hour) {
            pace = paceByMidnight({
              soFar: thisYear.total,
              hour: ammanHour(now),
              shareByHour: ly.share_by_hour,
              tooEarlyBefore,
            });
          }
        } else {
          thisYearError = r.message ?? r.status;
        }
      } catch (e) {
        thisYearError = (e as Error).message;
      }
    }

    const rec = cfg.get("forecast_record") as Record<string, unknown> | undefined;
    const record = rec
      ? {
          day: String(rec["day"] ?? ""),
          label: String(rec["label"] ?? ""),
          total: n(rec["total"]),
          orders: n(rec["orders"]),
        }
      : null;
    const fc = cfg.get("forecast_costs") as Record<string, unknown> | undefined;
    // "What sold": only the categories that were in Fyxx Friday (no beer, ice,
    // mixers...), from the sale's own price run plus the Bundles category.
    const inSale = await saleCategoryFilter(client, cfg.get("category_mapping"));
    return {
      items: {
        thisYear: onlySaleItems(thisYearItems, inSale),
        lastYear: onlySaleItems(
          toItems((ly as Record<string, unknown> | undefined)?.["items"]),
          inSale,
        ),
      },
      customers: {
        thisYear: thisYearCustomers,
        lastYear: toCustomers((ly as Record<string, unknown> | undefined)?.["customers"]),
      },
      costs: fc ? { metaAds: n(fc["meta_ads"]), flyers: n(fc["flyers"]) } : null,
      changes,
      saleStart: saleStart.toISOString(),
      hours: {
        thisYear: thisYearHours,
        lastYear: toHours((ly as Record<string, unknown> | undefined)?.["by_hour"]),
      },
      record,
      mode,
      now: now.toISOString(),
      dayStart: dayStart.toISOString(),
      lastYear,
      carts,
      thisYear,
      thisYearError,
      pace,
      tooEarlyBefore,
    };
  },
);

// ── Carts: one row per shopper's cart ─────────────────────────────────

export type CartRow = {
  session: string;
  units: number;
  value_full: number;
  value_friday: number;
  /** Cart margin (Zeid's formula, Odoo costs) and its sales without tax, at both prices. */
  margin_full: number;
  net_full: number;
  margin_friday: number;
  net_friday: number;
  items: Array<{ title: string; qty: number }>;
  first_at: string;
  last_at: string;
  checkout: boolean;
  utm_source: string | null;
  utm_medium: string | null;
  referrer: string | null;
};

/** Every shopper's cart (browser session), most recently active first (bf_carts_list). */
export const getCarts = createServerFn({ method: "GET" }).handler(async () => {
  const { assertAdmin } = await import("./admin-session.server");
  await assertAdmin();
  const client = await db();
  const { data, error } = await client.rpc("bf_carts_list", { p_limit: 500 });
  if (error) throw new Error(error.message);
  const rows = ((data as CartRow[] | null) ?? []).map((r) => ({
    ...r,
    units: n(r.units),
    value_full: n(r.value_full),
    value_friday: n(r.value_friday),
    margin_full: n(r.margin_full),
    net_full: n(r.net_full),
    margin_friday: n(r.margin_friday),
    net_friday: n(r.net_friday),
    items: (r.items ?? []).map((i) => ({ title: String(i.title ?? ""), qty: n(i.qty) })),
  }));
  rows.sort((a, b) => Date.parse(b.last_at) - Date.parse(a.last_at));
  return { rows };
});

// ── Offers on the site: on/off switches (bf_settings) ──────────────────

const OFFER_KEYS = [
  "gift_card_discount_enabled",
  "rewards_enabled",
  "rewards_preview_only",
  "rewards_strip_enabled",
  "last_piece_enabled",
  "show_planned_discount",
  "sale_extras_enabled",
] as const;
export type OfferKey = (typeof OFFER_KEYS)[number];

/** The /admin Offers switches and the gift card percent. */
export const getOfferSwitches = createServerFn({ method: "GET" }).handler(async () => {
  const { assertAdmin } = await import("./admin-session.server");
  await assertAdmin();
  const client = await db();
  const { data, error } = await client
    .from("bf_settings")
    .select("key, value")
    .in("key", [...OFFER_KEYS, "gift_card_discount_pct"]);
  if (error) throw new Error(error.message);
  const m = new Map(
    ((data ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value]),
  );
  return {
    gift_card_discount_enabled: m.get("gift_card_discount_enabled") === true,
    gift_card_discount_pct: n(m.get("gift_card_discount_pct")) || 10,
    rewards_enabled: m.get("rewards_enabled") === true,
    rewards_preview_only: m.get("rewards_preview_only") !== false,
    rewards_strip_enabled: m.get("rewards_strip_enabled") === true,
    last_piece_enabled: m.get("last_piece_enabled") === true,
    show_planned_discount: m.get("show_planned_discount") === true,
    sale_extras_enabled: m.get("sale_extras_enabled") === true,
  };
});

/** Turn one offer on or off. Live on the site within a minute, no Publish. */
export const setOfferSwitch = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ key: z.enum(OFFER_KEYS), enabled: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const client = await db();
    const { error } = await client
      .from("bf_settings")
      .upsert({ key: data.key, value: data.enabled, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/**
 * "Clear reviewed errors" on /admin/errors: copies every logged error into
 * bf_error_log_archive (kept, out of sight) and then removes it from
 * bf_error_log, so the page shows only what comes in afterwards.
 */
export const clearErrorLog = createServerFn({ method: "POST" }).handler(async () => {
  const { assertAdmin } = await import("./admin-session.server");
  await assertAdmin();
  const client = await db();
  let moved = 0;
  for (let round = 0; round < 20; round++) {
    const { data, error } = await client
      .from("bf_error_log")
      .select("*")
      .order("id", { ascending: true })
      .limit(500);
    if (error) throw new Error(error.message);
    const rows = (data as Array<{ id: number }> | null) ?? [];
    if (rows.length === 0) break;
    const saved = await client
      .from("bf_error_log_archive")
      .upsert(rows, { onConflict: "id", ignoreDuplicates: true });
    if (saved.error) throw new Error(`Archive failed: ${saved.error.message}`);
    const ids = rows.map((r) => r.id);
    const del = await client.from("bf_error_log").delete().in("id", ids);
    if (del.error) throw new Error(del.error.message);
    moved += ids.length;
    if (rows.length < 500) break;
  }
  return { moved };
});

// ── Visitors (anonymous visitor ID, from 23 Nov 2026) ──────────────────

export type VisitorRow = {
  visitor_id: string;
  visits: number;
  first_seen: string;
  last_seen: string;
  utm_source: string | null;
  utm_medium: string | null;
  visits_viewed: number;
  adds: number;
  visits_carted: number;
  checked_out: boolean;
};

/** Visitors (one per browser), how often each came, and what they did (bf_visitors). */
export const getVisitors = createServerFn({ method: "GET" })
  .validator((d: unknown) => RangeInput.parse(d))
  .handler(async ({ data: range }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { fetchSiteOrders } = await import("./shopify-admin.server");
    const client = await db();
    const [{ data, error }, shop] = await Promise.all([
      client.rpc("bf_visitors", { p_since: range.since, p_until: range.until, p_limit: 100 }),
      fetchSiteOrders(range.since, range.until),
    ]);
    if (error) throw new Error(error.message);

    // Orders through this site's checkout, split by how many visits the
    // browser had made by the time it ordered (cart attribute _bf_visitor).
    const paid = shop.status === "ok" ? shop.orders.filter((o) => !o.cancelled) : [];
    const withId = paid.filter((o) => o.visitorId);
    const visitsBefore = new Map<string, number>();
    if (withId.length) {
      const { data: vb, error: vbErr } = await client.rpc("bf_visits_before", {
        p_items: withId.map((o) => ({ visitor_id: o.visitorId, at: o.createdAt })),
      });
      if (vbErr) throw new Error(vbErr.message);
      for (const r of (vb as Array<{ visitor_id: string; at: string; visits: unknown }> | null) ??
        []) {
        visitsBefore.set(`${r.visitor_id}|${new Date(r.at).getTime()}`, n(r.visits));
      }
    }
    const split = {
      first: { orders: 0, sales: 0 },
      returning: { orders: 0, sales: 0, visits: 0 },
      unknown: { orders: 0, sales: 0 },
    };
    type VisitorOrders = {
      orders: number;
      sales: number;
      customer: string | null;
      orderList: Array<{ id: string; name: string }>;
    };
    const byVisitor = new Map<string, VisitorOrders>();
    for (const o of paid) {
      const v = o.visitorId
        ? (visitsBefore.get(`${o.visitorId}|${new Date(o.createdAt).getTime()}`) ?? 0)
        : 0;
      if (!o.visitorId || v === 0) {
        split.unknown.orders += 1;
        split.unknown.sales += o.total;
      } else if (v === 1) {
        split.first.orders += 1;
        split.first.sales += o.total;
      } else {
        split.returning.orders += 1;
        split.returning.sales += o.total;
        split.returning.visits += v;
      }
      if (o.visitorId) {
        const b = byVisitor.get(o.visitorId) ?? {
          orders: 0,
          sales: 0,
          customer: null,
          orderList: [],
        };
        b.orders += 1;
        b.sales += o.total;
        b.customer = b.customer ?? o.customerName ?? null;
        b.orderList.push({ id: o.id.split("/").pop() ?? o.id, name: o.name });
        byVisitor.set(o.visitorId, b);
      }
    }
    const r = (data ?? {}) as {
      totals?: Record<string, unknown>;
      by_visits?: Record<string, unknown>;
      rows?: VisitorRow[];
    };
    const t = r.totals ?? {};
    const b = r.by_visits ?? {};
    return {
      totals: {
        visitors: n(t["visitors"]),
        returning: n(t["returning"]),
        visits: n(t["visits"]),
        carted: n(t["carted"]),
        returningCarted: n(t["returning_carted"]),
        checkedOut: n(t["checked_out"]),
        returningCheckedOut: n(t["returning_checked_out"]),
      },
      byVisits: [
        { label: "1 visit", count: n(b["1"]) },
        { label: "2 visits", count: n(b["2"]) },
        { label: "3 visits", count: n(b["3"]) },
        { label: "4 or more", count: n(b["4+"]) },
      ],
      orders: {
        shopify: shop.status,
        first: split.first,
        returning: {
          orders: split.returning.orders,
          sales: split.returning.sales,
          avgVisits: split.returning.orders ? split.returning.visits / split.returning.orders : 0,
        },
        unknown: split.unknown,
      },
      rows: (r.rows ?? []).map((x) => ({
        ...x,
        orders: byVisitor.get(x.visitor_id)?.orders ?? 0,
        sales: byVisitor.get(x.visitor_id)?.sales ?? 0,
        customer: byVisitor.get(x.visitor_id)?.customer ?? null,
        orderList: byVisitor.get(x.visitor_id)?.orderList ?? [],
        visits: n(x.visits),
        visits_viewed: n(x.visits_viewed),
        adds: n(x.adds),
        visits_carted: n(x.visits_carted),
        checked_out: !!x.checked_out,
      })),
    };
  });

// ── Orders list (every order, cancelled and refunded ones included) ────

export type OrderListRow = {
  id: string;
  name: string;
  createdAt: string;
  total: number;
  currency: string;
  /** "site" = through this site's checkout; "later" = on myfyxx.com after a visit. */
  where: "site" | "later";
  cancelled: boolean;
  financialStatus: string | null;
  customer: string | null;
  source: string | null;
  medium: string | null;
  campaign: string | null;
  /** Visits by that browser up to the order (null when no visitor ID). */
  visits: number | null;
  isFirstOrder: boolean | null;
};

/** Every order through this site's checkout or on myfyxx.com after a visit, newest first. */
export const getOrdersList = createServerFn({ method: "GET" })
  .validator((d: unknown) => RangeInput.parse(d))
  .handler(async ({ data: range }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { fetchSiteOrders } = await import("./shopify-admin.server");
    const shop = await fetchSiteOrders(range.since, range.until);
    if (shop.status !== "ok") {
      return {
        status: shop.status,
        message: shop.status === "error" ? shop.message : null,
        rows: [] as OrderListRow[],
      };
    }
    const rows: Array<OrderListRow & { visitorId: string | null }> = [
      ...shop.orders.map((o) => ({
        id: o.id,
        name: o.name,
        createdAt: o.createdAt,
        total: o.total,
        currency: o.currency,
        where: "site" as const,
        cancelled: o.cancelled,
        financialStatus: o.financialStatus ?? null,
        customer: o.customerName ?? null,
        source: o.utm_source,
        medium: o.utm_medium,
        campaign: o.utm_campaign,
        visits: null,
        isFirstOrder: o.isFirstOrder,
        visitorId: o.visitorId ?? null,
      })),
      ...(shop.afterVisit ?? []).map((o) => ({
        id: o.id,
        name: o.name,
        createdAt: o.createdAt,
        total: o.total,
        currency: o.currency,
        where: "later" as const,
        cancelled: o.cancelled,
        financialStatus: o.financialStatus ?? null,
        customer: o.customerName ?? null,
        source: o.source,
        medium: o.medium,
        campaign: o.campaign,
        visits: null,
        isFirstOrder: o.isFirstOrder,
        visitorId: o.visitorId ?? null,
      })),
    ];
    const withId = rows.filter((r) => r.visitorId);
    if (withId.length) {
      const client = await db();
      const { data: vb } = await client.rpc("bf_visits_before", {
        p_items: withId.map((r) => ({ visitor_id: r.visitorId, at: r.createdAt })),
      });
      const m = new Map<string, number>();
      for (const v of (vb as Array<{ visitor_id: string; at: string; visits: unknown }> | null) ??
        []) {
        m.set(`${v.visitor_id}|${new Date(v.at).getTime()}`, n(v.visits));
      }
      for (const r of withId) {
        const v = m.get(`${r.visitorId}|${new Date(r.createdAt).getTime()}`);
        r.visits = v ? v : null;
      }
    }
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      status: "ok" as const,
      message: null,
      rows: rows.map(({ visitorId: _v, ...r }) => ({ ...r, id: r.id.split("/").pop() ?? r.id })),
    };
  });

// ── Free bottles bar (display only) ───────────────────────────────────

const FB_KEYS = [
  "rewards_enabled",
  "rewards_preview_only",
  "rewards_count_discounted",
  "free_delivery_threshold",
  "reward_1",
  "reward_2",
  "reward_3",
  "reward_4",
  "reward_5",
  "rewards_text",
  "rewards_slots",
] as const;

const FbSlot = z.object({
  name: z.string().max(120),
  image: z.string().max(500),
  text: z.string().max(240),
});
const FbSettings = z.object({
  count_discounted: z.boolean(),
  delivery: z.number().min(0).max(100000),
  thresholds: z.array(z.number().min(0).max(100000)).length(5),
  text: z.object({
    headline: z.string().max(80),
    away: z.string().max(160),
    card: z.string().max(160),
    done: z.string().max(160),
    soon: z.string().max(80),
    first: z.string().max(80),
    upgrade: z.string().max(80),
    current: z.string().max(80),
    labels: z.array(z.string().max(60)).length(6),
  }),
  slots: z.array(FbSlot).length(5),
});
export type FreeBottlesSettings = z.infer<typeof FbSettings>;

/** Everything the /admin "Free bottles bar" section edits. */
export const getFreeBottlesSettings = createServerFn({ method: "GET" }).handler(
  async (): Promise<FreeBottlesSettings> => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const client = await db();
    const { data, error } = await client
      .from("bf_settings")
      .select("key, value")
      .in("key", [...FB_KEYS]);
    if (error) throw new Error(error.message);
    const m = new Map(
      ((data ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value]),
    );
    const text = (m.get("rewards_text") ?? {}) as Record<string, unknown>;
    const labels = Array.isArray(text["labels"]) ? (text["labels"] as unknown[]).map(String) : [];
    const slots = Array.isArray(m.get("rewards_slots"))
      ? (m.get("rewards_slots") as unknown[])
      : [];
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    return {
      count_discounted: m.get("rewards_count_discounted") !== false,
      delivery: n(m.get("free_delivery_threshold")),
      thresholds: [1, 2, 3, 4, 5].map((i) => n(m.get(`reward_${i}`))),
      text: {
        headline: str(text["headline"]),
        away: str(text["away"]),
        card: str(text["card"]),
        done: str(text["done"]),
        soon: str(text["soon"]),
        first: str(text["first"]),
        upgrade: str(text["upgrade"]),
        current: str(text["current"]),
        labels: [0, 1, 2, 3, 4, 5].map((i) => labels[i] ?? ""),
      },
      slots: [0, 1, 2, 3, 4].map((i) => {
        const s = (slots[i] ?? {}) as Record<string, unknown>;
        return { name: str(s["name"]), image: str(s["image"]), text: str(s["text"]) };
      }),
    };
  },
);

/** Save the whole "Free bottles bar" section. Live on the site within a minute. */
export const setFreeBottlesSettings = createServerFn({ method: "POST" })
  .validator((d: unknown) => FbSettings.parse(d))
  .handler(async ({ data }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const client = await db();
    const now = new Date().toISOString();
    const rows: Array<{ key: string; value: unknown; updated_at: string }> = [
      { key: "rewards_count_discounted", value: data.count_discounted, updated_at: now },
      { key: "free_delivery_threshold", value: data.delivery, updated_at: now },
      ...data.thresholds.map((v, i) => ({ key: `reward_${i + 1}`, value: v, updated_at: now })),
      { key: "rewards_text", value: data.text, updated_at: now },
      { key: "rewards_slots", value: data.slots, updated_at: now },
    ];
    const { error } = await client.from("bf_settings").upsert(rows as never);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ── Links & ads: one row per tracking link ────────────────────────────

export type LinkRow = {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  sessions: number;
  product_views: number;
  cart_sessions: number;
  checkout_sessions: number;
  orders: number;
  revenue: number;
  new_customers: number;
  /** Visits (tab sessions) that placed at least one order. */
  ordered_sessions: number;
};

/** Sources that mean a Meta ad, whatever placement it ran on. */
const META_AD_SOURCES = new Set(["ig", "fb", "instagram", "facebook", "meta"]);

/**
 * /admin/links: every tagged link (each ad, email, story, banner) with its
 * funnel and the orders placed through this site's checkout. Read only.
 *
 * One rule for everything: a visit (tab session) belongs to the link its
 * first event carries, which is the first tagged link that browser ever came
 * from (bf_link_funnel). An order belongs to the visit that placed it
 * (_bf_session on the order), so it sits on the same row as that visit; an
 * order whose visit isn't in the event log falls back to the link on its
 * cart. One Meta ad is one row whether it ran on Facebook or Instagram.
 * Sales = Shopify's current total (after refunds and edits), without tips.
 * Visits and orders with no tag are summed into `untagged`; test links and
 * team visits are left out completely.
 */
export const getLinks = createServerFn({ method: "GET" })
  .validator((d: unknown) => RangeInput.parse(d))
  .handler(async ({ data: range }) => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const { fetchSiteOrders } = await import("./shopify-admin.server");
    const client = await db();
    const [funnel, shop, tests] = await Promise.all([
      client.rpc(
        "bf_link_funnel" as never,
        { p_since: range.since, p_until: range.until } as never,
      ),
      fetchSiteOrders(range.since, range.until),
      client.from("bf_settings").select("value").eq("key", "test_utm_sources").maybeSingle(),
    ]);
    if (funnel.error && !isMissing(funnel.error)) throw new Error(funnel.error.message);
    const testSources = new Set(
      (Array.isArray(tests.data?.value) ? (tests.data.value as unknown[]) : []).map((v) =>
        String(v).toLowerCase(),
      ),
    );

    const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
    type Tags = {
      src: string | null;
      med: string | null;
      camp: string | null;
      content: string | null;
    };
    /** Clean tags: null source = untagged, "test" = a test link (left out). */
    const tagsOf = (t: Tags): { source: string | null; test: boolean; t: Tags } => {
      let s = normalizeSource(blank(t.src));
      const m = blank(t.med);
      if (!s) return { source: null, test: false, t };
      if (testSources.has(s.toLowerCase())) return { source: s, test: true, t };
      // One Meta ad, one row: Facebook and Instagram placements together.
      if (m?.toLowerCase() === "paid-social" && META_AD_SOURCES.has(s.toLowerCase())) s = "meta";
      return { source: s, test: false, t: { ...t, src: s, med: m } };
    };
    const rows = new Map<string, LinkRow>();
    const untagged = { sessions: 0, cart_sessions: 0, orders: 0, revenue: 0 };
    const row = (t: Tags): LinkRow => {
      const m = blank(t.med);
      const c = blank(t.camp);
      const ct = blank(t.content);
      const k = key(t.src, m, c, ct);
      let r = rows.get(k);
      if (!r) {
        r = {
          utm_source: t.src,
          utm_medium: m,
          utm_campaign: c,
          utm_content: ct,
          sessions: 0,
          product_views: 0,
          cart_sessions: 0,
          checkout_sessions: 0,
          orders: 0,
          revenue: 0,
          new_customers: 0,
          ordered_sessions: 0,
        };
        rows.set(k, r);
      }
      return r;
    };

    type F = {
      utm_source: string | null;
      utm_medium: string | null;
      utm_campaign: string | null;
      utm_content: string | null;
      sessions: number | string;
      product_views: number | string;
      cart_sessions: number | string;
      checkout_sessions: number | string;
    };
    for (const f of (funnel.data as F[] | null) ?? []) {
      const tg = tagsOf({
        src: f.utm_source,
        med: f.utm_medium,
        camp: f.utm_campaign,
        content: f.utm_content,
      });
      if (tg.test) continue;
      if (!tg.source) {
        untagged.sessions += n(f.sessions);
        untagged.cart_sessions += n(f.cart_sessions);
        continue;
      }
      const r = row(tg.t);
      r.sessions += n(f.sessions);
      r.product_views += n(f.product_views);
      r.cart_sessions += n(f.cart_sessions);
      r.checkout_sessions += n(f.checkout_sessions);
    }

    // The link each ordering visit belongs to: its first event in the range,
    // the same rule bf_link_funnel uses for visits.
    let currency = "JOD";
    const sessionTags = new Map<string, { tags: Tags; internal: boolean }>();
    if (shop.status === "ok") {
      const ids = [...new Set(shop.orders.map((o) => o.sessionId).filter((v): v is string => !!v))];
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await client
          .from("bf_events")
          .select(
            "session_id, created_at, utm_source, utm_medium, utm_campaign, utm_content, referrer, internal",
          )
          .in("session_id", ids.slice(i, i + 200))
          .gte("created_at", range.since)
          .lt("created_at", range.until)
          .order("created_at", { ascending: true })
          .limit(20000);
        if (error) throw new Error(error.message);
        for (const e of (data ?? []) as Array<Record<string, string | boolean | null>>) {
          const sid = String(e["session_id"]);
          const seen = sessionTags.get(sid);
          if (seen) {
            if (e["internal"]) seen.internal = true;
            continue;
          }
          const src = (e["utm_source"] as string | null) ?? null;
          sessionTags.set(sid, {
            tags: {
              src,
              // As in bf_link_funnel: with no source, the referring site.
              med: src
                ? ((e["utm_medium"] as string | null) ?? null)
                : (e["referrer"] as string | null),
              camp: (e["utm_campaign"] as string | null) ?? null,
              content: (e["utm_content"] as string | null) ?? null,
            },
            internal: !!e["internal"],
          });
        }
      }

      const orderedSessions = new Map<LinkRow, Set<string>>();
      for (const o of shop.orders) {
        if (o.cancelled) continue;
        currency = o.currency;
        const fromVisit = o.sessionId ? sessionTags.get(o.sessionId) : undefined;
        if (fromVisit?.internal) continue; // the team's own test orders
        const tg = tagsOf(
          fromVisit?.tags ?? {
            src: o.utm_source,
            med: o.utm_medium,
            camp: o.utm_campaign,
            content: o.utm_content,
          },
        );
        if (tg.test) continue;
        const sales = o.net ?? o.total;
        if (!tg.source) {
          untagged.orders += 1;
          untagged.revenue += sales;
          continue;
        }
        const r = row(tg.t);
        r.orders += 1;
        r.revenue += sales;
        if (o.isFirstOrder) r.new_customers += 1;
        const set = orderedSessions.get(r) ?? new Set<string>();
        set.add(o.sessionId ?? o.id);
        orderedSessions.set(r, set);
      }
      for (const [r, set] of orderedSessions) r.ordered_sessions = set.size;
    }

    return {
      range,
      currency,
      rows: [...rows.values()].sort((a, b) => b.revenue - a.revenue || b.sessions - a.sessions),
      untagged,
      setup: {
        events: isMissing(funnel.error) ? ("missing" as const) : ("ok" as const),
        orders: shop.status,
      },
    };
  });

// ── Fyxx Rewards on the landing page ──────────────────────────────────

export type RewardsFunnelRow = { event: string; place: string; n: number; people: number };

/** Taps on the Rewards tiers, Log in / Join, and finished sign-ins / sign-ups, by place. */
export const getRewardsFunnel = createServerFn({ method: "GET" }).handler(async () => {
  const { assertAdmin } = await import("./admin-session.server");
  await assertAdmin();
  const client = await db();
  const { data, error } = await client.rpc("bf_rewards_funnel");
  if (error) throw new Error(error.message);
  return ((data as RewardsFunnelRow[] | null) ?? []).map((r) => ({
    event: String(r.event),
    place: String(r.place),
    n: n(r.n),
    people: n(r.people),
  }));
});

// ── Fyxx Friday customers after the sale (bf_cohort) ───────────────────

export type CohortRow = {
  segment: "new" | "retained" | "reactivated";
  customers: number;
  oldAccount: number;
  back: { d30: number; d60: number; d90: number; d180: number; d365: number };
  buyers: number;
  orders: number;
  spend: number;
  margin: number;
  costedNet: number;
  saleEnd: string;
};
export type CohortActivation = {
  newCustomers: number;
  activated: number;
  invited: number;
  activatedBefore: number;
  neverActivated: number;
};
export type CohortReport = {
  ff26: CohortRow[];
  ff25: CohortRow[];
  weeks: Array<{
    segment: string;
    week: number;
    buyers: number;
    orders: number;
    spend: number;
    margin: number;
  }>;
  updatedAt: string | null;
  /** Fyxx Friday buyers by Fyxx Rewards tier (Shopify tag "tier: X"): spend on the day. */
  tiers: Array<{
    tier: string;
    customers: number;
    newCustomers: number;
    orders: number;
    spend: number;
    checkedAt: string | null;
  }>;
  /** New online customers who activated their Shopify account on the sale day (2026 and 2025). */
  activation: Record<"ff26" | "ff25", CohortActivation | null>;
  /** What Fyxx Friday 2026 cost: Meta ads, flyers, free gifts (bf_settings.forecast_costs). */
  cost: { metaAds: number; flyers: number; gifts: number };
};

/** Customers of Fyxx Friday 2026 (and 2025 to compare): did they come back, what they spent since. */
export const getCohortReport = createServerFn({ method: "GET" }).handler(
  async (): Promise<CohortReport> => {
    const { assertAdmin } = await import("./admin-session.server");
    await assertAdmin();
    const client = await db();
    const rows = async (cohort: string): Promise<CohortRow[]> => {
      const { data, error } = await client.rpc("bf_cohort_report", { p_cohort: cohort });
      if (error) throw new Error(error.message);
      return ((data as Record<string, unknown>[] | null) ?? []).map((r) => ({
        segment: String(r["segment"]) as CohortRow["segment"],
        customers: n(r["customers"]),
        oldAccount: n(r["old_account"]),
        back: {
          d30: n(r["back_30"]),
          d60: n(r["back_60"]),
          d90: n(r["back_90"]),
          d180: n(r["back_180"]),
          d365: n(r["back_365"]),
        },
        buyers: n(r["buyers"]),
        orders: n(r["orders"]),
        spend: n(r["spend"]),
        margin: n(r["margin"]),
        costedNet: n(r["costed_net"]),
        saleEnd: String(r["sale_end"] ?? ""),
      }));
    };
    const [ff26, ff25] = await Promise.all([rows("ff26"), rows("ff25")]);
    const { data: w, error: we } = await client.rpc("bf_cohort_weeks", { p_cohort: "ff26" });
    if (we) throw new Error(we.message);
    const { data: t, error: te } = await client.rpc("bf_cohort_tiers", { p_cohort: "ff26" });
    if (te) throw new Error(te.message);
    const activationOf = async (cohort: string): Promise<CohortActivation | null> => {
      const { data, error } = await client.rpc("bf_cohort_activation", { p_cohort: cohort });
      if (error) throw new Error(error.message);
      const r = ((data as Record<string, unknown>[] | null) ?? [])[0];
      if (!r || !n(r["new_customers"])) return null;
      return {
        newCustomers: n(r["new_customers"]),
        activated: n(r["activated"]),
        invited: n(r["invited"]),
        activatedBefore: n(r["activated_before"]),
        neverActivated: n(r["never_activated"]),
      };
    };
    const [act26, act25] = await Promise.all([activationOf("ff26"), activationOf("ff25")]);
    const { data: cfg } = await client
      .from("bf_settings")
      .select("key, value")
      .in("key", ["cohort_refresh_ff26", "forecast_costs"]);
    const get = (k: string) =>
      ((cfg as Array<{ key: string; value: unknown }> | null) ?? []).find((x) => x.key === k)
        ?.value as Record<string, unknown> | undefined;
    const fc = get("forecast_costs") ?? {};
    return {
      ff26,
      ff25,
      weeks: ((w as Record<string, unknown>[] | null) ?? []).map((r) => ({
        segment: String(r["segment"]),
        week: n(r["week"]),
        buyers: n(r["buyers"]),
        orders: n(r["orders"]),
        spend: n(r["spend"]),
        margin: n(r["margin"]),
      })),
      activation: { ff26: act26, ff25: act25 },
      tiers: ((t as Record<string, unknown>[] | null) ?? []).map((r) => ({
        tier: String(r["tier"]),
        customers: n(r["customers"]),
        newCustomers: n(r["new_customers"]),
        orders: n(r["orders"]),
        spend: n(r["spend"]),
        checkedAt: (r["checked_at"] as string | null) ?? null,
      })),
      updatedAt: (get("cohort_refresh_ff26")?.["at"] as string | undefined) ?? null,
      cost: { metaAds: n(fc["meta_ads"]), flyers: n(fc["flyers"]), gifts: n(fc["gifts"]) },
    };
  },
);
