import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Switch } from "@/components/ui/switch";
import { FreeBottlesAdmin } from "@/components/admin/FreeBottlesAdmin";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  ErrorBox,
  fmtDate,
  fmtMoney,
  fmtNum,
  fmtPct,
  fmtRange,
  JumpNav,
  KindTag,
  Loading,
  Note,
  PageHeader,
  Panel,
  RangePicker,
  rangeFor,
  Section,
  SourceName,
  SourceSetupNotices,
  StatCard,
  TD,
  TDR,
  TH,
  THR,
  Toggle,
  TR,
  type Range,
  type RangeKey,
} from "@/components/admin/AdminUi";
import {
  getCarts,
  getCohortReport,
  type CohortRow,
  getOfferSwitches,
  setOfferSwitch,
  type OfferKey,
  getLeaving,
  getRewardsFunnel,
  getSalesForecast,
  getSources,
  getTopAdded,
  type Bucket,
  type CustomerRow,
  type CustomersDay,
  type DaySales,
  type HourCount,
  type ItemsSold,
  type SourceRow,
  getOrdersList,
  getVisitors,
} from "@/lib/admin.functions";
import { formatJod } from "@/lib/shopify";
import { describeSource, type SourceKind } from "@/lib/source-labels";

export const Route = createFileRoute("/admin/")({
  component: OverviewPage,
});

type TopAdded = Awaited<ReturnType<typeof getTopAdded>>;

function useTopAdded(range: "today" | "launch") {
  const fn = useServerFn(getTopAdded);
  return useQuery({
    queryKey: ["admin-top-added", range],
    queryFn: () => fn({ data: { range } }),
    staleTime: 30_000,
    retry: 1,
  });
}

function useLeaving(range: Range) {
  const fn = useServerFn(getLeaving);
  return useQuery({
    queryKey: ["admin-leaving", range],
    queryFn: () => fn({ data: range }),
    staleTime: 30_000,
    retry: 1,
  });
}

/** The "Jump to" bar, in page order. Titles must match the Section titles. */
const JUMP_LINKS = [
  { title: "The main numbers", label: "Main numbers" },
  { title: "All orders", label: "Orders" },
  { title: "Paid ads or free", label: "Paid or free" },
  { title: "Where visitors came from", label: "Where from" },
  { title: "Visitors who came back", label: "Came back" },
  { title: "Sales forecast", label: "Forecast" },
  { title: "Customers", label: "Customers" },
  { title: "After the sale", label: "After the sale" },
  { title: "Fyxx Rewards", label: "Rewards" },
  { title: "Carts", label: "Carts" },
  { title: "Most added to cart", label: "Most added" },
  { title: "After visiting this site", label: "After visiting" },
  { title: "Offers on the site", label: "Offers" },
  { title: "Free bottles bar", label: "Free bottles" },
];

function OverviewPage() {
  const [rangeKey, setRangeKey] = useState<RangeKey>("campaign");
  const range = rangeFor(rangeKey);
  const fn = useServerFn(getSources);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-sources", range],
    queryFn: () => fn({ data: range }),
    staleTime: 30_000,
    retry: 1,
  });
  const launch = useTopAdded("launch");
  const leaving = useLeaving(range);

  const t = data?.totals;
  const cur = data?.currency ?? "JOD";

  return (
    <>
      <PageHeader title="Overview">
        How the Fyxx Friday site is doing: how many people came, what they put in their cart and
        what they ordered. Main numbers first, details further down.
      </PageHeader>

      <JumpNav items={JUMP_LINKS} />

      <OffersSection />
      <FreeBottlesAdmin />

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <RangePicker value={rangeKey} onChange={setRangeKey} />
        <span className="text-xs text-muted-foreground">{fmtRange(range)} (Amman time)</span>
      </div>

      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data || !t ? (
        <Loading />
      ) : (
        <>
          <SourceSetupNotices {...data.setup} />

          <Section
            title="The main numbers"
            intro="The five numbers to watch. The sections below show where they come from."
          >
            <KeyNumbers
              totals={t}
              currency={cur}
              launch={launch.data}
              leaving={leaving.data}
              leavingLoading={leaving.isLoading}
            />
          </Section>

          <OrdersSection range={range} />

          <Section
            title="Paid ads or free"
            intro="Visits and orders from paid ads next to free channels (email, the app, our own posts). Shows what the ad money brings in."
          >
            <PaidVsFree rows={data.rows} currency={cur} />
          </Section>

          <Section
            title="Where visitors came from"
            intro="Each place visitors came from and how far they got, from the first visit to an order. Use it to see which links and ads work."
          >
            <SourcesList rows={data.rows} currency={cur} />
            <Note>
              A visit is one browser tab session, so someone coming back counts again. Orders are
              paid orders through this site&apos;s checkout, credited to where the visitor first
              came from. &quot;Direct or unknown&quot; means no tag on the link. Hold the pointer on
              a name to see the link tags behind it. Team visits and test links are left out.
            </Note>
          </Section>
        </>
      )}

      <VisitorsSection range={range} />

      <SalesForecastSection />
      <CustomersSection />
      <AfterSaleSection />
      <RewardsSection />

      <CartsSection />

      <TopAddedSection />

      <LeavingSection range={range} />
    </>
  );
}

/** The five headline tiles. */
function KeyNumbers({
  totals: t,
  currency,
  launch,
  leaving,
  leavingLoading,
}: {
  totals: {
    sessions: number;
    cart_sessions: number;
    checkout_sessions: number;
    orders: number;
    revenue: number;
  };
  currency: string;
  launch: TopAdded | undefined;
  leaving: Awaited<ReturnType<typeof getLeaving>> | undefined;
  leavingLoading: boolean;
}) {
  const laterOrders = leaving?.orders ?? 0;
  const orders = t.orders + laterOrders;
  const sales = t.revenue + (leaving?.revenue ?? 0);
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      <StatCard label="Visits" value={fmtNum(t.sessions)} sub="one browser tab session each" />
      <StatCard
        label="Added to cart"
        value={fmtNum(t.cart_sessions)}
        sub={`visits that added something (${fmtPct(t.cart_sessions, t.sessions)})`}
      />
      <StatCard
        label="Went to checkout"
        value={fmtNum(t.checkout_sessions)}
        sub={`visits that reached checkout (${fmtPct(t.checkout_sessions, t.sessions)})`}
      />
      <StatCard
        label="Cart value, full price"
        value={launch ? fmtMoney(launch.totals.valueFull) : "…"}
        sub="everything added since launch, before discounts"
      />
      <div className="col-span-2 sm:col-span-1">
        <StatCard
          label="Orders on myfyxx.com"
          value={leavingLoading ? "…" : fmtNum(orders)}
          sub={
            leavingLoading
              ? undefined
              : `${fmtMoney(sales, currency)} in sales. ${fmtNum(t.orders)} through this site's checkout, ${fmtNum(laterOrders)} later on myfyxx.com`
          }
        />
      </div>
    </div>
  );
}

type Group = { visits: number; carts: number; orders: number; sales: number };

/** Totals per Paid / Free / Unknown, from the same rows as the sources list. */
function PaidVsFree({ rows, currency }: { rows: SourceRow[]; currency: string }) {
  const groups: Record<SourceKind, Group> = {
    paid: { visits: 0, carts: 0, orders: 0, sales: 0 },
    free: { visits: 0, carts: 0, orders: 0, sales: 0 },
    unknown: { visits: 0, carts: 0, orders: 0, sales: 0 },
  };
  for (const r of rows) {
    const g = groups[describeSource(r.utm_source, r.utm_medium).kind];
    g.visits += r.sessions;
    g.carts += r.cart_sessions;
    g.orders += r.orders;
    g.sales += r.revenue;
  }
  const blurb: Record<SourceKind, string> = {
    paid: "Instagram and Facebook ads",
    free: "Email, the Fyxx app, our own posts",
    unknown: "No tag on the link",
  };
  return (
    <Panel className="overflow-x-auto p-0">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left">
            <th className={TH}>Type</th>
            <th className={THR}>Visits</th>
            <th className={THR}>Added to cart</th>
            <th className={THR}>Orders</th>
            <th className={THR}>Sales</th>
          </tr>
        </thead>
        <tbody>
          {(["paid", "free", "unknown"] as const).map((k) => {
            const g = groups[k];
            return (
              <tr key={k} className={TR}>
                <td className={TD}>
                  <KindTag kind={k} />
                  <span className="mt-0.5 block text-xs text-muted-foreground">{blurb[k]}</span>
                </td>
                <td className={TDR}>{fmtNum(g.visits)}</td>
                <td className={TDR}>{fmtNum(g.carts)}</td>
                <td className={TDR}>{fmtNum(g.orders)}</td>
                <td className={TDR}>{fmtMoney(g.sales, currency)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}

function Fig({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-display text-lg tabular-nums">{value}</dd>
    </div>
  );
}

/** Extra grey text under a source: campaign, or why the referring site is missing. */
/** What goes out: clicks to myfyxx.com / the app, and website orders after a visit. */
function LeavingSection({ range }: { range: Range }) {
  const { data, isLoading, error } = useLeaving(range);
  return (
    <Section
      title="After visiting this site"
      intro="Visitors who went on to myfyxx.com or the Fyxx app, and the orders they placed on myfyxx.com later. These are sales the site helped with outside its own checkout."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              label="Went to myfyxx.com"
              value={fmtNum(data.websiteClicks)}
              sub="link clicks"
            />
            <StatCard label="Went to the app" value={fmtNum(data.appClicks)} sub="link clicks" />
            <StatCard
              label="Orders later on myfyxx.com"
              value={fmtNum(data.orders)}
              sub="paid, within 30 days of a visit"
            />
            <StatCard
              label="Sales from those orders"
              value={fmtMoney(data.revenue, data.currency)}
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th className={TH}>Link clicked</th>
                    <th className={TH}>Went to</th>
                    <th className={THR}>Clicks</th>
                    <th className={THR}>Visits</th>
                  </tr>
                </thead>
                <tbody>
                  {data.clicks.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-muted-foreground">
                        Nobody has clicked out yet.
                      </td>
                    </tr>
                  ) : (
                    data.clicks.map((c) => (
                      <tr key={`${c.destination}|${c.link}`} className={TR}>
                        <td className={TD}>{c.link}</td>
                        <td className={TD}>
                          {c.destination === "app" ? "Fyxx app" : "myfyxx.com"}
                        </td>
                        <td className={TDR}>{fmtNum(c.clicks)}</td>
                        <td className={TDR}>{fmtNum(c.people)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </Panel>
            <Panel className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th className={TH}>First came from</th>
                    <th className={THR}>Orders</th>
                    <th className={THR}>Sales</th>
                    <th className={THR}>New customers</th>
                  </tr>
                </thead>
                <tbody>
                  {data.bySource.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-muted-foreground">
                        No orders on myfyxx.com from Friday visitors yet.
                      </td>
                    </tr>
                  ) : (
                    data.bySource.map((r) => (
                      <tr key={`${r.source}|${r.medium}`} className={TR}>
                        <td className={TD}>
                          <SourceName source={r.source} medium={r.medium} />
                        </td>
                        <td className={TDR}>{fmtNum(r.orders)}</td>
                        <td className={TDR}>{fmtMoney(r.revenue, data.currency)}</td>
                        <td className={TDR}>{fmtNum(r.new_customers)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </Panel>
          </div>
          <Note>
            Clicks: visitors tapping a link from this site to myfyxx.com or the Fyxx app. Orders
            later: paid orders on myfyxx.com from a browser that visited this site in the 30 days
            before (needs the small snippet in the myfyxx.com theme). Orders in the app can&apos;t
            be linked: the app doesn&apos;t share the browser. Team visits are left out.
          </Note>
        </>
      )}
    </Section>
  );
}

/** Margin % as in Zeid's sheet: margin / sales without the 16% tax. */
const marginPct = (margin: number, net: number) =>
  net > 0 ? `${((margin / net) * 100).toFixed(1)}%` : "";

/** One bucket minus a part of it (e.g. website minus the Fyxx Friday site). */
function minusBucket(all: Bucket, part: Bucket): Bucket {
  const out = { ...all };
  for (const k of Object.keys(out) as Array<keyof Bucket>) out[k] = all[k] - part[k];
  return out;
}

/** Add buckets together (Digital = website + app; staff = staff + other). */
function sumBuckets(...bs: Bucket[]): Bucket {
  const out: Bucket = {
    orders: 0,
    total: 0,
    margin: 0,
    costedNet: 0,
    uncosted: 0,
    giftCards: 0,
    memberOrders: 0,
    memberTotal: 0,
    newCustomers: 0,
    noCustomer: 0,
    giftOrders: 0,
    giftCost: 0,
  };
  for (const b of bs) for (const k of Object.keys(out) as Array<keyof Bucket>) out[k] += b[k];
  return out;
}

/** "Most added to cart": adds, visits, full value, top first-touch source. */
/** "Sales forecast": carts at Friday prices before the sale, live sales and pace on the
 *  day, and this year vs last year by channel. */
function SalesForecastSection() {
  const fn = useServerFn(getSalesForecast);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-sales-forecast"],
    queryFn: () => fn(),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
  return (
    <Section
      title="Sales forecast"
      intro={
        data?.mode === "before"
          ? "What the sale could bring in, from what people have in their carts now, and last year's Fyxx Friday by channel."
          : "Shopify sales on Fyxx Friday, every channel, against last year. Updates every 5 minutes."
      }
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data ? (
        <Loading />
      ) : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          {data.mode === "before" && data.carts ? (
            <Panel className="space-y-2">
              <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                Digital, estimate from carts
              </p>
              <p className="font-display text-2xl tabular-nums">{formatJod(data.carts.value)}</p>
              <p className="text-xs text-muted-foreground">
                In {data.carts.carts} carts right now, at Friday prices.
              </p>
              {data.carts.costedNet > 0 && (
                <p className="text-sm">
                  Margin{" "}
                  <span className="tabular-nums">
                    {formatJod(data.carts.margin)} (
                    {marginPct(data.carts.margin, data.carts.costedNet)})
                  </span>
                </p>
              )}
              <ul className="space-y-1 pt-1 text-sm">
                {data.carts.rates.map((r) => (
                  <li key={r} className="flex justify-between gap-3">
                    <span>If {Math.round(r * 100)}% of carts buy</span>
                    <span className="text-right tabular-nums">
                      {formatJod((data.carts?.value ?? 0) * r)}
                      {data.carts && data.carts.costedNet > 0 && (
                        <span className="block text-xs text-muted-foreground">
                          Margin {formatJod(data.carts.margin * r)}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="pt-1 text-xs text-muted-foreground">
                Items taken out of a cart are still counted, so this runs a little high. Margin as
                in Zeid&apos;s sale sheet: price without the 16% sales tax, minus cost.
                {data.carts.uncosted > 0 &&
                  ` ${formatJod(data.carts.uncosted)} with no known cost (gift cards and the like) is left out of the margin.`}
              </p>
            </Panel>
          ) : (
            <Panel className="space-y-2">
              <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                {data.mode === "friday" ? "So far today" : "Fyxx Friday total"}
              </p>
              {data.thisYear ? (
                <>
                  <p className="font-display text-2xl tabular-nums">
                    {formatJod(data.thisYear.total)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {data.thisYear.orders} orders since 00:00, every channel.
                  </p>
                  <p className="text-sm">
                    Without in-store and Dine-In{" "}
                    <span className="tabular-nums">
                      {formatJod(
                        data.thisYear.total -
                          data.thisYear.channels.inStore.total -
                          data.thisYear.channels.dineIn.total,
                      )}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {data.thisYear.orders -
                        data.thisYear.channels.inStore.orders -
                        data.thisYear.channels.dineIn.orders}{" "}
                      orders: website, app and staff orders.
                    </span>
                  </p>
                  {data.record && data.record.total > 0 && (
                    <p className="text-sm">
                      {data.thisYear.total >= data.record.total ? (
                        <span className="font-medium text-emerald-700">
                          New record! Beats {data.record.label} ({formatJod(data.record.total)})
                        </span>
                      ) : (
                        <>
                          Record to beat: {data.record.label}{" "}
                          <span className="tabular-nums">{formatJod(data.record.total)}</span>
                          <span className="block text-xs text-muted-foreground tabular-nums">
                            {formatJod(data.record.total - data.thisYear.total)} to go (
                            {Math.round((data.thisYear.total / data.record.total) * 100)}% there)
                          </span>
                        </>
                      )}
                    </p>
                  )}
                  {data.changes &&
                    (data.changes.cancelled.orders > 0 ||
                      data.changes.edited.orders > 0 ||
                      data.changes.tips > 0) && (
                      <div className="rounded-lg bg-foreground/5 px-3 py-2 text-xs">
                        <p className="mb-1 text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                          Changes (online orders)
                        </p>
                        {data.changes.cancelled.orders > 0 && (
                          <p>
                            Cancelled: {data.changes.cancelled.orders} orders,{" "}
                            <span className="tabular-nums">
                              {formatJod(data.changes.cancelled.total)}
                            </span>{" "}
                            <span className="text-muted-foreground">(not counted)</span>
                          </p>
                        )}
                        {data.changes.edited.orders > 0 && (
                          <p>
                            Edited or refunded after placing: {data.changes.edited.orders} orders,{" "}
                            <span className="tabular-nums">
                              {data.changes.edited.change > 0 ? "+" : ""}
                              {formatJod(data.changes.edited.change)}
                            </span>{" "}
                            <span className="text-muted-foreground">(already in the total)</span>
                          </p>
                        )}
                        {data.changes.tips > 0 && (
                          <p>
                            Tips:{" "}
                            <span className="tabular-nums">{formatJod(data.changes.tips)}</span>{" "}
                            <span className="text-muted-foreground">
                              (not counted, as in Shopify&apos;s reports)
                            </span>
                          </p>
                        )}
                      </div>
                    )}
                  {data.thisYear.costedNet > 0 && (
                    <MarginBox day={data.thisYear} costs={data.costs} lastYear={data.lastYear} />
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Shopify sales can&apos;t be read right now. Try again in a few minutes.
                </p>
              )}
              {data.mode === "friday" && (
                <div className="border-t border-border pt-2">
                  <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                    At this pace by midnight
                  </p>
                  <p className="font-display text-2xl tabular-nums">
                    {data.pace !== null ? formatJod(data.pace) : "Too early to tell"}
                  </p>
                  {data.pace !== null && data.thisYear && data.thisYear.total > 0 && (
                    <p className="text-sm">
                      Margin about{" "}
                      <span className="tabular-nums">
                        {formatJod((data.pace * data.thisYear.margin) / data.thisYear.total)}
                      </span>
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {data.pace !== null
                      ? "Based on last year's hour-by-hour pattern."
                      : `Shown from ${data.tooEarlyBefore}:00. Based on last year's hour-by-hour pattern.`}
                  </p>
                </div>
              )}
            </Panel>
          )}
          {data.lastYear && (
            <ChannelCompare
              lastYear={data.lastYear}
              thisYear={data.thisYear}
              before={data.mode === "before"}
            />
          )}
          {data.hours.lastYear && (
            <HoursChart
              thisYear={data.hours.thisYear}
              lastYear={data.hours.lastYear}
              nowHour={data.mode === "friday" ? ammanNowHour(data.now) : null}
              saleStart={data.saleStart}
              now={data.now}
            />
          )}
          {data.items.thisYear && (
            <ItemsSoldPanel thisYear={data.items.thisYear} lastYear={data.items.lastYear} />
          )}
        </div>
      )}
    </Section>
  );
}

const CHANNEL_NAME: Record<string, string> = {
  website: "Website",
  app: "Mobile app",
  staff: "Staff order",
  other: "Other",
};
const count = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });
const share = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "";
const howLong = (days: number) =>
  days >= 365
    ? `${(days / 365).toFixed(1)} years`
    : days >= 60
      ? `${Math.round(days / 30)} months`
      : `${days} days`;

/** "Customers": who bought on Fyxx Friday, new vs returning, accounts created. */
function CustomersSection() {
  const fn = useServerFn(getSalesForecast);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-sales-forecast"],
    queryFn: () => fn(),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
  const c = data?.customers.thisYear ?? null;
  const ly = data?.customers.lastYear ?? null;
  const was = (v: number | null | undefined) =>
    v === null || v === undefined ? undefined : `2025: ${count(v)}`;
  return (
    <Section
      title="Customers"
      intro="Who bought on Fyxx Friday online (website, app and staff orders), by Shopify customer, after merges. New = their first order ever. The shop is counted by order."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data ? (
        <Loading />
      ) : !c ? (
        <Note>Shows once Fyxx Friday has started.</Note>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Customers who bought" value={count(c.buyers)} sub={was(ly?.buyers)} />
            <StatCard
              label="New (first order ever)"
              value={count(c.newBuyers)}
              sub={`${share(c.newBuyers, c.buyers)} of buyers, ${formatJod(c.newTotal)}${
                ly ? `. 2025: ${count(ly.newBuyers)}` : ""
              }`}
            />
            <StatCard
              label="Returning"
              value={count(c.returningBuyers)}
              sub={`${share(c.returningBuyers, c.buyers)} of buyers, ${formatJod(c.returningTotal)}${
                ly ? `. 2025: ${count(ly.returningBuyers)}` : ""
              }`}
            />
            <StatCard
              label="Accounts created"
              value={c.created === null ? "n/a" : count(c.created)}
              sub={`${count(c.createdBought)} of them bought${
                c.created ? ` (${share(c.createdBought, c.created)})` : ""
              }${ly?.created !== null && ly?.created !== undefined ? `. 2025: ${count(ly.created)} created, ${count(ly.createdBought)} bought` : ""}`}
            />
          </div>
          {c.types && <CustomerTypes now={c.types} was={ly?.types ?? null} />}
          <div className="grid gap-3 lg:grid-cols-2">
            <Panel>
              <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                New customers: when they made their account
              </p>
              <Bars
                total={c.newBuyers}
                rows={[
                  [
                    "Made it today",
                    c.newByAccountAge.createdToday,
                    ly?.newByAccountAge.createdToday,
                  ],
                  [
                    "In the last 30 days",
                    c.newByAccountAge.under30Days,
                    ly?.newByAccountAge.under30Days,
                  ],
                  [
                    "1 to 12 months ago",
                    c.newByAccountAge.under1Year,
                    ly?.newByAccountAge.under1Year,
                  ],
                  ["Over a year ago", c.newByAccountAge.over1Year, ly?.newByAccountAge.over1Year],
                ]}
              />
              <AccountActivation />
            </Panel>
            <Panel>
              <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                Returning customers: time since their last order
              </p>
              <Bars
                total={c.returningBuyers}
                rows={[
                  [
                    "Under 3 months",
                    c.returningByGap.under3Months,
                    ly?.returningByGap.under3Months,
                  ],
                  ["3 to 12 months", c.returningByGap.under1Year, ly?.returningByGap.under1Year],
                  ["Over a year", c.returningByGap.over1Year, ly?.returningByGap.over1Year],
                  ...(c.returningByGap.sameDayOnly > 0
                    ? ([
                        ["First order earlier today", c.returningByGap.sameDayOnly, undefined],
                      ] as const)
                    : []),
                ]}
              />
            </Panel>
          </div>
          <TierBreakdown />
          <div className="grid gap-3 lg:grid-cols-2">
            <CustomerList
              title="Had an account for over a year, first order today"
              rows={c.sleepers}
              dayLabel="Account age"
            />
            <CustomerList
              title="Back after more than a year"
              rows={c.comebacks}
              dayLabel="Away for"
            />
          </div>
          {(c.noCustomer || c.inStore) && (
            <Panel>
              <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                Walk-ins with no name (Cash &amp; Carry, draft orders with no customer)
              </p>
              <div className="mt-2 grid grid-cols-3 gap-3 text-sm">
                <WalkIn
                  label="Online and staff"
                  orders={c.noCustomer?.orders ?? 0}
                  total={c.noCustomer?.total ?? 0}
                  lyOrders={ly?.noCustomer?.orders}
                />
                <WalkIn
                  label="Shop"
                  orders={c.inStore?.noCustomer ?? 0}
                  total={c.inStore?.noCustomerTotal ?? 0}
                  lyOrders={ly?.inStore?.noCustomer}
                />
                <WalkIn
                  label="Total"
                  orders={(c.noCustomer?.orders ?? 0) + (c.inStore?.noCustomer ?? 0)}
                  total={(c.noCustomer?.total ?? 0) + (c.inStore?.noCustomerTotal ?? 0)}
                  lyOrders={
                    ly ? (ly.noCustomer?.orders ?? 0) + (ly.inStore?.noCustomer ?? 0) : undefined
                  }
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Not counted as new or returning: we don&apos;t know who they are.
              </p>
              {c.staffAccounts && c.staffAccounts.orders > 0 && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Also left out of customers: {count(c.staffAccounts.orders)} orders on staff
                  accounts ({formatJod(c.staffAccounts.total)}), employees ordering on their own
                  account. They are not walk-ins and not counted above.
                </p>
              )}
            </Panel>
          )}
          <p className="text-xs text-muted-foreground">
            {count(c.moreThanOneOrder)} customers ordered more than once today.
            {c.inStore
              ? ` Shop (Retail and Dine-In): ${count(c.inStore.orders)} orders, ${count(
                  c.inStore.newCustomers,
                )} from first-time customers.`
              : ""}{" "}
            Accounts created counts every new Shopify customer today, also ones made by staff or at
            the till. Grey numbers are Fyxx Friday 2025.
          </p>
        </div>
      )}
    </Section>
  );
}

type Types = NonNullable<CustomersDay["types"]>;
const TYPE_ROWS: Array<{ key: keyof Types; label: string; note: string; color: string }> = [
  { key: "new", label: "New", note: "first order ever", color: "bg-ff-red" },
  {
    key: "retained",
    label: "Retained",
    note: "also ordered in the 6 months before",
    color: "bg-[var(--ff-burgundy)]",
  },
  {
    key: "reactivated",
    label: "Reactivated",
    note: "back after 6 months or more",
    color: "bg-amber-500",
  },
];

/** New vs retained vs reactivated buyers, with the return rate, against 2025. */
function CustomerTypes({ now, was }: { now: Types; was: Types | null }) {
  const sum = (t: Types) => t.new.buyers + t.retained.buyers + t.reactivated.buyers;
  const total = sum(now);
  const lyTotal = was ? sum(was) : 0;
  const returnRate = (t: Types, all: number) =>
    all > 0 ? Math.round(((t.retained.buyers + t.reactivated.buyers) / all) * 100) : 0;
  return (
    <Panel>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
          New vs retained vs reactivated
        </p>
        <p className="text-sm">
          Return rate{" "}
          <span className="font-display text-xl tabular-nums">{returnRate(now, total)}%</span>
          {was && lyTotal > 0 && (
            <span className="ml-1 text-xs text-muted-foreground">
              (2025: {returnRate(was, lyTotal)}%)
            </span>
          )}
        </p>
      </div>
      <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-foreground/10">
        {TYPE_ROWS.map((r) => (
          <span
            key={r.key}
            className={r.color}
            style={{ width: `${total > 0 ? (now[r.key].buyers / total) * 100 : 0}%` }}
          />
        ))}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {TYPE_ROWS.map((r) => (
          <div key={r.key}>
            <p className="flex items-center gap-1.5 text-xs">
              <span className={`inline-block size-2 rounded-full ${r.color}`} />
              {r.label}
              <span className="text-muted-foreground">({r.note})</span>
            </p>
            <p className="font-display text-xl tabular-nums">
              {count(now[r.key].buyers)}{" "}
              <span className="text-sm text-muted-foreground">
                {share(now[r.key].buyers, total)}
              </span>
            </p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {formatJod(now[r.key].total)}
              {now[r.key].buyers > 0 && `, ${formatJod(now[r.key].total / now[r.key].buyers)} each`}
              {was && `. 2025: ${count(was[r.key].buyers)} (${share(was[r.key].buyers, lyTotal)})`}
            </p>
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Return rate = buyers who had ordered before (retained + reactivated). Online and staff
        orders; walk-ins and the shop left out.
      </p>
    </Panel>
  );
}

function WalkIn({
  label,
  orders,
  total,
  lyOrders,
}: {
  label: string;
  orders: number;
  total: number;
  lyOrders: number | undefined;
}) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-display text-xl tabular-nums">{count(orders)} orders</p>
      <p className="text-xs text-muted-foreground tabular-nums">
        {formatJod(total)}
        {lyOrders !== undefined ? `. 2025: ${count(lyOrders)}` : ""}
      </p>
    </div>
  );
}

const TIER_ORDER = ["Platinum", "Gold", "Silver", "Blue", "No tier"];
const TIER_DOT: Record<string, string> = {
  Platinum: "bg-slate-500",
  Gold: "bg-amber-500",
  Silver: "bg-slate-300",
  Blue: "bg-sky-500",
  "No tier": "bg-foreground/20",
};

/** Fyxx Friday buyers by Fyxx Rewards tier, and what each tier spent on the day. */
function TierBreakdown() {
  const fn = useServerFn(getCohortReport);
  const { data } = useQuery({
    queryKey: ["admin-cohort"],
    queryFn: () => fn(),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const rows = [...(data?.tiers ?? [])].sort(
    (a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier),
  );
  if (rows.length === 0) return null;
  const all = rows.reduce(
    (t, r) => ({
      customers: t.customers + r.customers,
      orders: t.orders + r.orders,
      spend: t.spend + r.spend,
    }),
    { customers: 0, orders: 0, spend: 0 },
  );
  const maxAvg = Math.max(1, ...rows.map((r) => (r.customers ? r.spend / r.customers : 0)));
  const jod3 = (v: number) =>
    v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const checked = rows.find((r) => r.checkedAt)?.checkedAt ?? null;
  return (
    <Panel className="overflow-x-auto">
      <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
        By Fyxx Rewards tier
      </p>
      <table className="mt-2 w-full min-w-[560px] text-xs">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="pb-1 font-normal">Tier</th>
            <th className="pb-1 text-right font-normal">Customers</th>
            <th className="pb-1 text-right font-normal">Orders</th>
            <th className="pb-1 text-right font-normal">Spent (JOD)</th>
            <th className="pb-1 pl-3 font-normal">Average per customer (JOD)</th>
            <th className="pb-1 text-right font-normal">Average order (JOD)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const avg = r.customers ? r.spend / r.customers : 0;
            return (
              <tr key={r.tier} className="border-t border-border/60">
                <td className="py-1.5 pr-2">
                  <span
                    className={`mr-1.5 inline-block size-2 rounded-full ${TIER_DOT[r.tier] ?? "bg-foreground/20"}`}
                  />
                  {r.tier}
                  {r.newCustomers > 0 && (
                    <span className="block text-[10px] text-muted-foreground">
                      {count(r.newCustomers)} new on the day
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-right tabular-nums">
                  {count(r.customers)}
                  <span className="block text-[10px] text-muted-foreground">
                    {share(r.customers, all.customers)}
                  </span>
                </td>
                <td className="py-1.5 text-right tabular-nums">{count(r.orders)}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {jod3(r.spend)}
                  <span className="block text-[10px] text-muted-foreground">
                    {share(r.spend, all.spend)}
                  </span>
                </td>
                <td className="py-1.5 pl-3">
                  <span className="flex items-center gap-2">
                    <span className="h-2 flex-1 rounded-sm bg-foreground/5">
                      <span
                        className="block h-2 rounded-sm bg-ff-red"
                        style={{ width: `${(avg / maxAvg) * 100}%` }}
                      />
                    </span>
                    <span className="w-16 text-right tabular-nums">{jod3(avg)}</span>
                  </span>
                </td>
                <td className="py-1.5 text-right tabular-nums">
                  {r.orders ? jod3(r.spend / r.orders) : "–"}
                </td>
              </tr>
            );
          })}
          <tr className="border-t border-border font-medium">
            <td className="py-1.5">All</td>
            <td className="py-1.5 text-right tabular-nums">{count(all.customers)}</td>
            <td className="py-1.5 text-right tabular-nums">{count(all.orders)}</td>
            <td className="py-1.5 text-right tabular-nums">{jod3(all.spend)}</td>
            <td className="py-1.5 pl-3 text-right tabular-nums">
              {all.customers ? jod3(all.spend / all.customers) : "–"}
            </td>
            <td className="py-1.5 text-right tabular-nums">
              {all.orders ? jod3(all.spend / all.orders) : "–"}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted-foreground">
        Everyone who bought on Fyxx Friday with a Shopify customer (online, staff orders and shop
        till orders with the customer on them; walk-ins and staff accounts left out). Tier from the
        Fyxx Rewards tag in Shopify
        {checked ? `, checked ${fmtDate(checked)}` : ""}, so a shopper whose Black Friday spend
        moved them up shows their new tier. Spent = Shopify&apos;s Total sales for 27 Nov.
      </p>
    </Panel>
  );
}

/** Under "New customers: when they made their account": who activated their Shopify account on the day. */
function AccountActivation() {
  const fn = useServerFn(getCohortReport);
  const { data } = useQuery({
    queryKey: ["admin-cohort"],
    queryFn: () => fn(),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const a = data?.activation.ff26;
  if (!a) return null;
  const ly = data?.activation.ff25 ?? null;
  const notYet = a.newCustomers - a.activated;
  return (
    <div className="mt-3 space-y-1 border-t border-border/60 pt-2 text-xs">
      <p className="flex flex-wrap justify-between gap-2">
        <span>Activated their account on Fyxx Friday</span>
        <span className="tabular-nums">
          {count(a.activated)} of {count(a.newCustomers)}
          <span className="ml-1 text-muted-foreground">{share(a.activated, a.newCustomers)}</span>
          {ly && (
            <span className="ml-1 text-foreground/40">
              ({count(ly.activated)} of {count(ly.newCustomers)})
            </span>
          )}
        </span>
      </p>
      <p className="flex flex-wrap justify-between gap-2">
        <span>Not activated</span>
        <span className="tabular-nums">
          {count(notYet)}
          {ly && (
            <span className="ml-1 text-foreground/40">
              ({count(ly.newCustomers - ly.activated)})
            </span>
          )}
        </span>
      </p>
      <p className="text-[11px] leading-snug text-muted-foreground">
        Not activated: {count(a.neverActivated)} checked out without an account, {count(a.invited)}{" "}
        invited but not accepted, {count(a.activatedBefore)} had activated before the day. Activated
        = Shopify account state ENABLED. Shopify gives no activation date, so the day is when the
        account was created with a password, or a Fyxx Rewards sign-up on the Friday site that day
        (matched to the order by visitor).
      </p>
    </div>
  );
}

function Bars({
  rows,
  total,
}: {
  rows: ReadonlyArray<readonly [string, number, number | undefined]>;
  total: number;
}) {
  const max = Math.max(1, ...rows.map((r) => Math.max(r[1], r[2] ?? 0)));
  return (
    <ul className="mt-3 space-y-2">
      {rows.map(([label, v, lyv]) => (
        <li key={label} className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-2 text-xs">
          <span>{label}</span>
          <span className="space-y-0.5">
            <span
              className="block h-2.5 rounded-sm bg-ff-red"
              style={{ width: `${(v / max) * 100}%` }}
            />
            {lyv !== undefined && lyv > 0 && (
              <span
                className="block h-1.5 rounded-sm bg-foreground/15"
                style={{ width: `${(lyv / max) * 100}%` }}
              />
            )}
          </span>
          <span className="text-right tabular-nums">
            {count(v)}
            <span className="ml-1 text-muted-foreground">{share(v, total)}</span>
            {lyv !== undefined && <span className="ml-1 text-foreground/40">({count(lyv)})</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function CustomerList({
  title,
  rows,
  dayLabel,
}: {
  title: string;
  rows: CustomerRow[];
  dayLabel: string;
}) {
  return (
    <Panel>
      <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
        {title} ({rows.length})
      </p>
      {rows.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">None.</p>
      ) : (
        <table className="mt-2 w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="pb-1 font-normal">Order</th>
              <th className="pb-1 font-normal">Channel</th>
              <th className="pb-1 text-right font-normal">{dayLabel}</th>
              <th className="pb-1 text-right font-normal">Spent (JOD)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.order} className="border-t border-border/60">
                <td className="py-1 pr-2">
                  <a
                    className="underline-offset-2 hover:underline"
                    href={`https://admin.shopify.com/store/drynksapp/orders?query=${encodeURIComponent(r.order.replace("#", ""))}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {r.order}
                  </a>
                </td>
                <td className="py-1 pr-2">{CHANNEL_NAME[r.channel] ?? r.channel}</td>
                <td className="py-1 text-right tabular-nums">{howLong(r.days)}</td>
                <td className="py-1 text-right tabular-nums">
                  {r.total.toLocaleString("en-US", {
                    minimumFractionDigits: 3,
                    maximumFractionDigits: 3,
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

const SEGMENTS: Array<{ key: CohortRow["segment"]; label: string; note: string }> = [
  { key: "new", label: "New", note: "first order on Fyxx Friday" },
  { key: "reactivated", label: "Reactivated", note: "back after 6+ months" },
  { key: "retained", label: "Retained", note: "regulars, for comparison" },
];
const WINDOWS = [
  { key: "d30", days: 30, label: "30 days" },
  { key: "d60", days: 60, label: "60 days" },
  { key: "d90", days: 90, label: "90 days" },
  { key: "d180", days: 180, label: "6 months" },
  { key: "d365", days: 365, label: "1 year" },
] as const;

/**
 * "After the sale": the Fyxx Friday 2026 buyers (frozen list, bf_cohort) and
 * what they did next: came back within 30/60/90/180/365 days, spend and margin
 * since, against Fyxx Friday 2025's buyers and what the sale cost.
 */
function AfterSaleSection() {
  const fn = useServerFn(getCohortReport);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-cohort"],
    queryFn: () => fn(),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const jod3 = (v: number) =>
    v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return (
    <Section
      title="After the sale"
      intro="Everyone who bought on Fyxx Friday 2026, followed from the day after: did they come back, and what have they spent since. Every channel, the shop included. Updated every night."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data ? (
        <Loading />
      ) : data.ff26.length === 0 ? (
        <Note>The list of Fyxx Friday customers isn&apos;t set up yet.</Note>
      ) : (
        (() => {
          const by = (rows: CohortRow[], k: CohortRow["segment"]) =>
            rows.find((r) => r.segment === k);
          const saleEnd = Date.parse(data.ff26[0]!.saleEnd);
          const daysSince = Math.max(0, Math.floor((Date.now() - saleEnd) / 86_400_000));
          const won = ["new", "reactivated"] as const;
          const wonMargin = won.reduce((t, k) => t + (by(data.ff26, k)?.margin ?? 0), 0);
          const wonSpend = won.reduce((t, k) => t + (by(data.ff26, k)?.spend ?? 0), 0);
          const cost = data.cost.metaAds + data.cost.flyers + data.cost.gifts;
          const paid = cost > 0 ? Math.min(100, (wonMargin / cost) * 100) : 0;
          const weeks = Array.from(
            { length: Math.max(1, ...data.weeks.map((w) => w.week)) },
            (_, i) => {
              const wk = i + 1;
              const of = (k: string) =>
                data.weeks.find((w) => w.week === wk && w.segment === k)?.spend ?? 0;
              return {
                week: `W${wk}`,
                New: of("new"),
                Reactivated: of("reactivated"),
                Retained: of("retained"),
              };
            },
          );
          return (
            <div className="space-y-3">
              <div className="grid gap-3 lg:grid-cols-3">
                <StatCard
                  label="Days since Fyxx Friday"
                  value={count(daysSince)}
                  sub={
                    data.updatedAt
                      ? `Orders checked ${fmtDate(data.updatedAt)}`
                      : "Orders not checked yet"
                  }
                />
                <StatCard
                  label="New + reactivated: spent since"
                  value={formatJod(wonSpend)}
                  sub={`Margin ${formatJod(wonMargin)}`}
                />
                <Panel>
                  <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                    Paid back
                  </p>
                  <p className="mt-1 font-display text-2xl tabular-nums">{Math.round(paid)}%</p>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-foreground/10">
                    <span className="block h-full bg-ff-red" style={{ width: `${paid}%` }} />
                  </div>
                  <p className="mt-1 text-xs leading-snug text-muted-foreground">
                    Margin from new and reactivated customers since the sale, against what the sale
                    cost: {formatJod(cost)} (Meta ads {jod3(data.cost.metaAds)}, flyers{" "}
                    {jod3(data.cost.flyers)}, free gifts {jod3(data.cost.gifts)}).
                  </p>
                </Panel>
              </div>
              <Panel className="overflow-x-auto">
                <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                  Came back to order again
                </p>
                <table className="mt-2 w-full min-w-[640px] text-xs">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="pb-1 font-normal">Group</th>
                      {WINDOWS.map((w) => (
                        <th key={w.key} className="pb-1 text-right font-normal">
                          {w.label}
                        </th>
                      ))}
                      <th className="pb-1 text-right font-normal">Orders since</th>
                      <th className="pb-1 text-right font-normal">Spent since (JOD)</th>
                      <th className="pb-1 text-right font-normal">Per customer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {SEGMENTS.map((sg) => {
                      const r = by(data.ff26, sg.key);
                      const ly = by(data.ff25, sg.key);
                      if (!r) return null;
                      return (
                        <tr key={sg.key} className="border-t border-border/60 align-top">
                          <td className="py-1.5 pr-2">
                            {sg.label} ({count(r.customers)})
                            <span className="block text-[10px] text-muted-foreground">
                              {sg.note}
                              {sg.key === "new" && r.oldAccount > 0
                                ? `; ${count(r.oldAccount)} had an old account`
                                : ""}
                            </span>
                          </td>
                          {WINDOWS.map((w) => {
                            const reached = daysSince >= w.days;
                            const v = r.back[w.key];
                            return (
                              <td key={w.key} className="py-1.5 text-right tabular-nums">
                                {v > 0 || reached ? (
                                  <>
                                    {share(v, r.customers) || "0%"}
                                    <span className="block text-[10px] text-muted-foreground">
                                      {count(v)}
                                      {!reached ? " so far" : ""}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-muted-foreground">not yet</span>
                                )}
                                {ly && ly.customers > 0 && (
                                  <span className="block text-[10px] text-foreground/40">
                                    2025: {share(ly.back[w.key], ly.customers) || "0%"}
                                  </span>
                                )}
                              </td>
                            );
                          })}
                          <td className="py-1.5 text-right tabular-nums">{count(r.orders)}</td>
                          <td className="py-1.5 text-right tabular-nums">
                            {jod3(r.spend)}
                            {r.costedNet > 0 && (
                              <span className="block text-[10px] text-muted-foreground">
                                margin {jod3(r.margin)}
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 text-right tabular-nums">
                            {r.customers > 0 ? jod3(r.spend / r.customers) : "–"}
                            {ly && ly.customers > 0 && (
                              <span className="block text-[10px] text-foreground/40">
                                2025 after a year: {jod3(ly.spend / ly.customers)}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-muted-foreground">
                  Came back = ordered again within that many days of Fyxx Friday (any channel).
                  &quot;Not yet&quot; until that many days have passed. Grey: Fyxx Friday
                  2025&apos;s buyers over the same time (their spend is their full year after).
                </p>
              </Panel>
              {data.weeks.length > 0 && (
                <Panel>
                  <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
                    Spent per week after the sale (JOD)
                  </p>
                  <div className="mt-3 h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={weeks} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                        <CartesianGrid
                          vertical={false}
                          stroke="currentColor"
                          strokeOpacity={0.08}
                        />
                        <XAxis dataKey="week" tick={{ fontSize: 10 }} tickLine={false} />
                        <YAxis tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                        <Tooltip formatter={(v) => formatJod(Number(v))} />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Bar dataKey="New" stackId="a" fill="var(--ff-red)" />
                        <Bar dataKey="Reactivated" stackId="a" fill="#f59e0b" />
                        <Bar
                          dataKey="Retained"
                          stackId="a"
                          fill="var(--ff-burgundy)"
                          fillOpacity={0.35}
                          radius={[2, 2, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Panel>
              )}
              <p className="text-xs text-muted-foreground">
                The list of customers is fixed: 2026 buyers of 27 Nov (tags FF26_NEW_CUSTOMER,
                FF26_REACTIVATED). Walk-ins (Cash &amp; Carry) can&apos;t be followed. Shop sales
                count when the till order has the customer on it. Margin uses today&apos;s Odoo
                costs.
              </p>
            </div>
          );
        })()
      )}
    </Section>
  );
}

/** Fyxx Rewards on this site: tiers opened, Log in / Join taps, sign-ins, new accounts, member orders. */
function RewardsSection() {
  const fn = useServerFn(getRewardsFunnel);
  const salesFn = useServerFn(getSalesForecast);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-rewards-funnel"],
    queryFn: () => fn(),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
  // Member orders come with the day's sales (same data as the sales forecast).
  const { data: sales } = useQuery({
    queryKey: ["admin-sales-forecast"],
    queryFn: () => salesFn(),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
  const places = [
    { key: "home", label: "Home" },
    { key: "cart", label: "Cart" },
    { key: "product", label: "Product page" },
  ];
  const steps = [
    { event: "tier_points_open", label: "Opened the Rewards tiers" },
    { event: "tier_points_login_tap", label: "Tapped Log in" },
    { event: "tier_points_join_tap", label: "Tapped Join" },
    { event: "rewards_signin", label: "Signed in (already a member)", strong: true },
    { event: "rewards_signup", label: "Created an account (new member)", strong: true },
  ];
  const count = (event: string, place?: string) =>
    (data ?? [])
      .filter((r) => r.event === event && (!place || r.place === place))
      .reduce((t, r) => t + r.people, 0);
  const members = sales?.thisYear ?? null;
  return (
    <Section
      title="Fyxx Rewards"
      intro="People who looked at Fyxx Rewards on this site, signed in or created an account. Counted once per visit; team visits left out."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data ? (
        <Loading />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className={TH}>Step</th>
                  {places.map((p) => (
                    <th key={p.key} className={THR}>
                      {p.label}
                    </th>
                  ))}
                  <th className={THR}>Total</th>
                </tr>
              </thead>
              <tbody>
                {steps.map((st) => (
                  <tr key={st.event} className={TR}>
                    <td className={TD}>
                      <span className={st.strong ? "font-medium" : ""}>{st.label}</span>
                    </td>
                    {places.map((p) => (
                      <td key={p.key} className={TDR}>
                        {count(st.event, p.key) || "–"}
                      </td>
                    ))}
                    <td className={`${TDR} ${st.strong ? "font-medium" : ""}`}>
                      {count(st.event)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
          <Panel className="space-y-2">
            <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
              Orders by signed-in members
            </p>
            {members ? (
              <>
                <p className="font-display text-2xl tabular-nums">{members.memberOrders}</p>
                <p className="text-xs text-muted-foreground">
                  {formatJod(members.memberTotal)} in orders since 00:00 Friday.
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Counted from Friday 00:00.</p>
            )}
            <p className="pt-1 text-xs text-muted-foreground">
              Orders where the shopper was signed in to Fyxx Rewards on this site at checkout (their
              email and address are filled in for them, so the order earns their points). Counted
              from carts made after the 27 Nov update.
            </p>
          </Panel>
        </div>
      )}
    </Section>
  );
}

/** Items sold by category (today vs 2025) and the best sellers. Retail only, no Dine-In. */
function ItemsSoldPanel({
  thisYear,
  lastYear,
}: {
  thisYear: ItemsSold;
  lastYear: ItemsSold | null;
}) {
  const cats = thisYear.byCategory.slice(0, 12);
  const lyQty = new Map((lastYear?.byCategory ?? []).map((c) => [c.name, c.qty]));
  const max = Math.max(1, ...cats.map((c) => Math.max(c.qty, lyQty.get(c.name) ?? 0)));
  const totalQty = thisYear.byCategory.reduce((t, c) => t + c.qty, 0);
  const lyTotal = (lastYear?.byCategory ?? []).reduce((t, c) => t + c.qty, 0);
  const qty = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return (
    <Panel className="lg:col-span-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
          What sold (bottles and items, without Dine-In)
        </p>
        <p className="text-xs text-muted-foreground">
          {qty(totalQty)} items
          {lyTotal > 0 ? ` (2025: ${qty(lyTotal)})` : ""}
        </p>
      </div>
      <div className="mt-3 grid gap-6 lg:grid-cols-2">
        <div>
          <p className="mb-2 text-xs font-medium">By category</p>
          <ul className="space-y-1.5">
            {cats.map((c) => {
              const ly = lyQty.get(c.name) ?? 0;
              return (
                <li
                  key={c.name}
                  className="grid grid-cols-[7rem_1fr_auto] items-center gap-2 text-xs"
                >
                  <span className="truncate">{c.name}</span>
                  <span className="space-y-0.5">
                    <span
                      className="block h-2.5 rounded-sm bg-ff-red"
                      style={{ width: `${(c.qty / max) * 100}%` }}
                    />
                    {ly > 0 && (
                      <span
                        className="block h-1.5 rounded-sm bg-foreground/15"
                        style={{ width: `${(ly / max) * 100}%` }}
                      />
                    )}
                  </span>
                  <span className="text-right tabular-nums">
                    {qty(c.qty)}
                    {ly > 0 && <span className="ml-1 text-foreground/40">({qty(ly)})</span>}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Red: 2026. Grey (and in brackets): Fyxx Friday 2025.
          </p>
        </div>
        <div>
          <p className="mb-2 text-xs font-medium">Best sellers</p>
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-1 font-normal">#</th>
                <th className="pb-1 font-normal">Product</th>
                <th className="pb-1 text-right font-normal">Sold</th>
                <th className="pb-1 text-right font-normal">Sales (JOD)</th>
              </tr>
            </thead>
            <tbody>
              {thisYear.top.map((t, i) => (
                <tr key={t.name} className="border-t border-border/60">
                  <td className="py-1 pr-2 text-muted-foreground tabular-nums">{i + 1}</td>
                  <td className="py-1 pr-2">
                    {t.name}
                    <span className="block text-[10px] text-muted-foreground">{t.category}</span>
                  </td>
                  <td className="py-1 text-right tabular-nums">{qty(t.qty)}</td>
                  <td className="py-1 text-right tabular-nums">
                    {t.sales.toLocaleString("en-US", {
                      minimumFractionDigits: 3,
                      maximumFractionDigits: 3,
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Only categories that were in Fyxx Friday are shown (the product types in the sale&apos;s
        price list, plus bundles), so beer, ice, mixers and other items that weren&apos;t on sale
        are left out, for 2026 and 2025 alike. Every channel (online, app, staff orders and the
        shop&apos;s Retail sales); Dine-In, gift cards and tips left out. Category = Shopify product
        type (online) or Odoo product category (shop).
      </p>
    </Panel>
  );
}

/**
 * Margins in the "so far today" box: Black Friday (without Dine-In), the whole
 * day, free gifts (already taken off) and marketing (Meta ads, flyers).
 */
function MarginBox({
  day,
  costs,
  lastYear,
}: {
  day: DaySales;
  costs: { metaAds: number; flyers: number } | null;
  lastYear: DaySales | null;
}) {
  const bf = minusBucket(day, day.channels.dineIn);
  const lyBf = lastYear ? minusBucket(lastYear, lastYear.channels.dineIn) : null;
  const marketing = costs ? costs.metaAds + costs.flyers : 0;
  const line = (label: string, v: number, pct?: string, strong?: boolean) => (
    <p className={`flex justify-between gap-3 text-sm ${strong ? "font-medium" : ""}`}>
      <span>{label}</span>
      <span className="text-right tabular-nums">
        {formatJod(v)}
        {pct ? <span className="ml-1 text-xs text-muted-foreground">{pct}</span> : null}
      </span>
    </p>
  );
  return (
    <div className="space-y-1 border-t border-border pt-2">
      {line(
        "Black Friday margin (without Dine-In)",
        bf.margin,
        bf.costedNet > 0 ? marginPct(bf.margin, bf.costedNet) : undefined,
        true,
      )}
      {lyBf && lyBf.costedNet > 0 && (
        <p className="text-right text-[11px] text-muted-foreground tabular-nums">
          2025: {formatJod(lyBf.margin)} ({marginPct(lyBf.margin, lyBf.costedNet)})
        </p>
      )}
      {line(
        "Whole day margin (incl. Dine-In)",
        day.margin,
        day.costedNet > 0 ? marginPct(day.margin, day.costedNet) : undefined,
      )}
      {day.giftOrders > 0 && (
        <p className="text-xs text-muted-foreground">
          Free gifts: {day.giftOrders} orders, cost {formatJod(day.giftCost)}, already taken off the
          margins above.
        </p>
      )}
      {costs && marketing > 0 && (
        <>
          <p className="pt-1 text-xs text-muted-foreground">
            Marketing: Meta ads {formatJod(costs.metaAds)} + flyers {formatJod(costs.flyers)} ={" "}
            {formatJod(marketing)}
          </p>
          {line("Black Friday margin after marketing", bf.margin - marketing, undefined, true)}
        </>
      )}
    </div>
  );
}

/** Hour of the day in Amman (UTC+3) for an ISO time. */
const ammanNowHour = (iso: string) => new Date(Date.parse(iso) + 3 * 3_600_000).getUTCHours();

/** Orders per hour (Amman time), today against last year's Fyxx Friday, every channel. */
function HoursChart({
  thisYear,
  lastYear,
  nowHour,
  saleStart,
  now,
}: {
  thisYear: HourCount[] | null;
  lastYear: HourCount[];
  nowHour: number | null;
  saleStart: string;
  now: string;
}) {
  // Orders or money (JOD), per hour and per minute.
  const [metric, setMetric] = useState<"orders" | "total">("orders");
  const isMoney = metric === "total";
  const val = (x: HourCount) => x[metric];
  // Average pace since the sale opened (10:00), today and over the same hours last year.
  const startHour = ammanNowHour(saleStart);
  const end = Math.min(Date.parse(now), Date.parse(saleStart) + (24 - startHour) * 3_600_000);
  const hoursOpen = Math.max((end - Date.parse(saleStart)) / 3_600_000, 0);
  const sinceStart = (list: HourCount[], upTo: number) =>
    list.slice(startHour, upTo + 1).reduce((t, x) => t + val(x), 0);
  const today = thisYear ? sinceStart(thisYear, 23) : 0;
  const perHour = hoursOpen > 0 ? today / hoursOpen : null;
  const lyPerHour = sinceStart(lastYear, 23) / (24 - startHour);
  const peak = thisYear ? Math.max(...thisYear.slice(startHour).map(val)) : 0;
  const fmt1 = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  const jod = (v: number) =>
    v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const big = (v: number) => (isMoney ? jod(v) : fmt1(v));
  const perMin = (v: number) => (isMoney ? jod(v / 60) : (v / 60).toFixed(2));
  const unit = isMoney ? "JOD" : "orders";
  const every = (ph: number) => (ph > 0 ? `one every ${fmt1(60 / ph)} min` : "");
  const rows = lastYear.map((ly, h) => ({
    hour: `${String(h).padStart(2, "0")}:00`,
    // Hours still to come today stay empty rather than showing 0.
    y2026: thisYear && (nowHour === null || h <= nowHour) ? val(thisYear[h]!) : null,
    y2025: val(ly),
    o2026: thisYear ? thisYear[h]!.orders : null,
    o2025: ly.orders,
    s2026: thisYear ? thisYear[h]!.total : null,
    s2025: ly.total,
  }));
  const busiest = thisYear
    ? thisYear.reduce((best, x, h) => (val(x) > val(thisYear[best]!) ? h : best), 0)
    : null;
  const tab = (key: "orders" | "total", label: string) => (
    <button
      type="button"
      onClick={() => setMetric(key)}
      className={`rounded-full px-2.5 py-0.5 text-xs ${
        metric === key ? "bg-foreground text-background" : "text-muted-foreground"
      }`}
    >
      {label}
    </button>
  );
  return (
    <Panel className="lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
            {isMoney ? "Sales per hour" : "Orders per hour"}
          </p>
          <span className="flex rounded-full border border-border p-0.5">
            {tab("orders", "Orders")}
            {tab("total", "Money (JOD)")}
          </span>
        </div>
        {busiest !== null && thisYear && thisYear[busiest]!.orders > 0 && (
          <p className="text-xs text-muted-foreground">
            Busiest hour today: {String(busiest).padStart(2, "0")}:00 with{" "}
            {thisYear[busiest]!.orders} orders ({formatJod(thisYear[busiest]!.total)})
          </p>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <p className="font-display text-2xl tabular-nums">
            {perHour !== null ? big(perHour) : "–"}
          </p>
          <p className="text-xs text-muted-foreground">
            {unit} per hour since {String(startHour).padStart(2, "0")}:00
          </p>
        </div>
        <div>
          <p className="font-display text-2xl tabular-nums">
            {perHour !== null ? perMin(perHour) : "–"}
          </p>
          <p className="text-xs text-muted-foreground">
            {unit} per minute{!isMoney && perHour ? ` (${every(perHour)})` : ""}
          </p>
        </div>
        <div>
          <p className="font-display text-2xl tabular-nums">{peak ? big(peak) : "–"}</p>
          <p className="text-xs text-muted-foreground">
            in the busiest hour{peak ? ` (${perMin(peak)} per minute)` : ""}
          </p>
        </div>
        <div>
          <p className="font-display text-2xl tabular-nums text-foreground/50">{big(lyPerHour)}</p>
          <p className="text-xs text-muted-foreground">
            {unit} per hour in 2025 ({String(startHour).padStart(2, "0")}:00 to midnight,{" "}
            {perMin(lyPerHour)} per minute)
          </p>
        </div>
      </div>
      <div className="mt-3 h-56">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={rows}
            margin={{ top: 4, right: 8, bottom: 0, left: isMoney ? 0 : -20 }}
            barGap={1}
          >
            <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.08} />
            <XAxis dataKey="hour" tick={{ fontSize: 10 }} interval={1} tickLine={false} />
            <YAxis
              allowDecimals={false}
              tick={{ fontSize: 10 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => (isMoney ? v.toLocaleString("en-US") : String(v))}
            />
            <Tooltip
              cursor={{ fillOpacity: 0.06 }}
              formatter={(_v, name, item) => {
                const p = item?.payload as (typeof rows)[number] | undefined;
                const y = name === "2026 (today)";
                const orders = y ? p?.o2026 : p?.o2025;
                const sales = y ? p?.s2026 : p?.s2025;
                return [
                  `${orders ?? 0} orders${sales != null ? `, ${formatJod(sales)}` : ""}`,
                  name,
                ];
              }}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar
              dataKey="y2025"
              name="2025"
              fill="var(--ff-burgundy)"
              fillOpacity={0.25}
              radius={[2, 2, 0, 0]}
            />
            <Bar dataKey="y2026" name="2026 (today)" fill="var(--ff-red)" radius={[2, 2, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Amman time, every channel (online, app, staff orders and both Odoo tills), whole order
        totals incl. Dine-In. Grey: Fyxx Friday 2025 (28 Nov 2025). Hover a bar for orders and
        sales.
      </p>
    </Panel>
  );
}

/** This year vs last year: total, Digital (website + app), in store, staff orders. */
function ChannelCompare({
  lastYear,
  thisYear,
  before,
}: {
  lastYear: DaySales;
  thisYear: DaySales | null;
  before: boolean;
}) {
  const digital = (d: DaySales) => sumBuckets(d.channels.website, d.channels.app);
  const staff = (d: DaySales) => sumBuckets(d.channels.staff, d.channels.other);
  // Black Friday = everything except Dine-In (food and drinks at the bar aren't part of the sale).
  const blackFriday = (d: DaySales) => minusBucket(d, d.channels.dineIn);
  const rows: Array<{
    label: string;
    sub?: boolean;
    level2?: boolean;
    strong?: boolean;
    pick: (d: DaySales) => Bucket;
  }> = [
    { label: "Black Friday total (without Dine-In)", strong: true, pick: blackFriday },
    { label: "Whole day (incl. Dine-In)", strong: true, pick: (d) => d },
    {
      label: "Total without in-store and Dine-In",
      strong: true,
      pick: (d) =>
        sumBuckets(d.channels.website, d.channels.app, d.channels.staff, d.channels.other),
    },
    { label: "Digital (website + app)", strong: true, pick: digital },
    // Website split by the Shopify sales channel: "Online Store" = myfyxx.com,
    // "Lovable" = the Fyxx Friday site.
    { label: "Website sales", sub: true, pick: (d) => d.channels.website },
    {
      label: "Online Store",
      level2: true,
      pick: (d) => minusBucket(d.channels.website, d.channels.fridaySite),
    },
    { label: "Lovable", level2: true, pick: (d) => d.channels.fridaySite },
    { label: "Mobile app", sub: true, pick: (d) => d.channels.app },
    {
      label: "Shop (Retail + Dine-In)",
      strong: true,
      pick: (d) => sumBuckets(d.channels.inStore, d.channels.dineIn),
    },
    { label: "Retail", sub: true, pick: (d) => d.channels.inStore },
    { label: "Dine-In", sub: true, pick: (d) => d.channels.dineIn },
    { label: "Staff and other orders (draft, phone)", strong: true, pick: staff },
  ];
  const num = (v: number) =>
    v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const avg = (b: Bucket) => (b.orders > 0 ? b.total / b.orders : null);
  const mPct = (b: Bucket) => (b.costedNet > 0 ? marginPct(b.margin, b.costedNet) : "");
  /** Change against 2025 as a small pill: green up, red down; nothing when 2025 was 0. */
  const Change = ({ now, was }: { now: number; was: number | null }) => {
    if (was === null || !(was > 0)) return null;
    const pct = Math.round(((now - was) / was) * 100);
    const up = pct >= 0;
    return (
      <span
        className={`ml-1.5 inline-block rounded-full px-1.5 py-px text-[10px] font-medium ${
          up ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
        }`}
      >
        {up ? "+" : ""}
        {pct}%
      </span>
    );
  };
  /**
   * One number: 2026 on top with its change, 2025 underneath in grey. Before
   * the sale (no 2026 yet) just the 2025 number.
   */
  const Metric = ({
    now,
    was,
    show,
    nowNote,
    wasNote,
  }: {
    now: number | null | undefined;
    was: number | null;
    show: (v: number) => string;
    nowNote?: string | undefined;
    wasNote?: string | undefined;
  }) => {
    if (now === undefined)
      return (
        <span className="tabular-nums">
          {was === null ? "–" : show(was)}
          {wasNote && <span className="text-xs text-muted-foreground"> {wasNote}</span>}
        </span>
      );
    return (
      <>
        {/* 2026: dark and a little larger. */}
        <span className="font-medium text-foreground tabular-nums">
          {now === null ? "–" : show(now)}
          {nowNote && <span className="text-xs font-normal"> {nowNote}</span>}
        </span>
        {now !== null && <Change now={now} was={was} />}
        {/* 2025: small, light grey, with a "2025" tag, so it reads as the reference. */}
        <span className="mt-1 block text-[11px] text-foreground/40 tabular-nums">
          <span className="mr-1 rounded bg-foreground/5 px-1 py-px text-[9px] tracking-wider">
            2025
          </span>
          {was === null || was === 0 ? "–" : show(was)}
          {was ? (wasNote ? ` ${wasNote}` : "") : ""}
        </span>
      </>
    );
  };
  return (
    <Panel className="overflow-x-auto p-0">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left">
            <th className={TH}>
              By channel
              <span className="mt-0.5 block text-[10px] font-normal text-foreground/40">
                Dark: 2026 so far. Grey: 2025.
              </span>
            </th>
            <th className={THR}>Sales (JOD)</th>
            <th className={THR}>Orders</th>
            <th className={THR}>Average order</th>
            <th className={THR}>New customers</th>
            <th className={THR}>Margin (JOD)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const was = r.pick(lastYear);
            const now = thisYear ? r.pick(thisYear) : null;
            const has = now !== null;
            return (
              <tr key={r.label} className={`${TR} ${r.strong ? "" : "text-[13px]"}`}>
                <td className={TD}>
                  <span
                    className={
                      r.level2
                        ? "block pl-8 text-[12px] text-muted-foreground"
                        : r.sub
                          ? "block pl-4 text-muted-foreground"
                          : r.strong
                            ? "font-medium"
                            : ""
                    }
                  >
                    {r.label}
                  </span>
                </td>
                <td className={TDR}>
                  <Metric now={has ? now.total : undefined} was={was.total} show={num} />
                </td>
                <td className={TDR}>
                  <Metric now={has ? now.orders : undefined} was={was.orders} show={String} />
                </td>
                <td className={TDR}>
                  <Metric now={has ? avg(now) : undefined} was={avg(was)} show={num} />
                </td>
                <td className={TDR}>
                  <Metric
                    now={has ? now.newCustomers : undefined}
                    was={was.newCustomers}
                    show={String}
                  />
                </td>
                <td className={TDR}>
                  <Metric
                    now={has ? (now.costedNet > 0 ? now.margin : null) : undefined}
                    was={was.costedNet > 0 ? was.margin : null}
                    show={num}
                    nowNote={has ? mPct(now) : undefined}
                    wasNote={mPct(was)}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground sm:px-4">
        {before
          ? "Fyxx Friday 2025 (28 Nov 2025); 2026 fills in from Friday. "
          : "Fyxx Friday 2026 so far on top, the whole of 2025 (28 Nov 2025) underneath in grey; the pill is the change. "}
        Whole day, 00:00 to midnight Amman time. Shopify orders, cancelled ones left out. Online
        Store = myfyxx.com; Lovable = the Fyxx Friday site (friday.myfyxx.com). New customers:
        orders that were the shopper&apos;s first ever Fyxx order (orders with no customer attached,
        common in store, can&apos;t be counted). Margin as in Zeid&apos;s sale sheet: price after
        discounts without the 16% sales tax, minus cost, on items with a known cost; free gifts
        count as cost, gift cards left out. 2025 margin uses Shopify&apos;s cost at the time of
        sale; 2026 uses Odoo costs, with the free gifts&apos; cost taken off. Dine-In 2025 = The
        Green Room vendors and corkage. In 2026 the shop&apos;s sales are read straight from Odoo
        POS and split by product category, not by till: food, cocktails, Spirits (BTG), mixers,
        water and coffee are Dine-In, everything else is Retail (an order counts where most of its
        value is). In 2025 in-store was Shopify POS.
      </p>
    </Panel>
  );
}

/** "Offers on the site": on/off switches, live on the site without a Publish. */
function OffersSection() {
  const queryClient = useQueryClient();
  const getFn = useServerFn(getOfferSwitches);
  const setFn = useServerFn(setOfferSwitch);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-offers"],
    queryFn: () => getFn(),
    staleTime: 10_000,
  });
  const [saving, setSaving] = useState<OfferKey | null>(null);
  const flip = async (key: OfferKey, enabled: boolean) => {
    setSaving(key);
    try {
      await setFn({ data: { key, enabled } });
      await queryClient.invalidateQueries({ queryKey: ["admin-offers"] });
      toast.success(enabled ? "Switched on" : "Switched off", {
        description: "Live on the site within a minute.",
      });
    } catch (e) {
      toast.error("Couldn't save", { description: (e as Error).message });
    } finally {
      setSaving(null);
    }
  };
  const rows: Array<{ key: OfferKey; title: string; description: string; on: boolean }> = data
    ? [
        {
          key: "gift_card_discount_enabled",
          title: `Gift cards ${data.gift_card_discount_pct}% off`,
          description: `The gift card sticker in the hero shows "${data.gift_card_discount_pct}% OFF", crossed-out prices and the lower price. Set up the matching discount in Shopify first: the cart charges Shopify's price.`,
          on: data.gift_card_discount_enabled,
        },
        {
          key: "rewards_enabled",
          title: "Free bottles bar (replaces the Green Room mystery gift)",
          description:
            "The progress bar with five stars (JOD 50 to 250, each a better free bottle): home page, product cards and pages, the cart, the floating cart bar and a short message after each add to cart. Display only: no bottle is added to orders. Amounts, text and bottles: see Free bottles bar below.",
          on: data.rewards_enabled,
        },
        {
          key: "rewards_preview_only",
          title: "Free bottles bar: preview only for me",
          description:
            "On: only phones that opened friday.myfyxx.com/?preview=rewards see the bar (?preview=off hides it again). Off: everyone sees it while the switch above is on.",
          on: data.rewards_preview_only,
        },
        {
          key: "rewards_strip_enabled",
          title: "Fyxx Rewards line",
          description:
            'The thin "Members earn up to 2x points" line with See tiers, under the hero on the home page and under Add to cart on product pages.',
          on: data.rewards_strip_enabled,
        },
        {
          key: "last_piece_enabled",
          title: "Last piece label",
          description:
            'Red "Last piece" text on product cards and product pages when only one is left in stock.',
          on: data.last_piece_enabled,
        },
        {
          key: "show_planned_discount",
          title: "Show the Friday % before 10:00",
          description:
            'Product photos show the real planned discount ("-25% off on Friday") instead of a blurred number before the sale starts. Off: blurred again. From 10:00 Friday the real Shopify discount shows either way.',
          on: data.show_planned_discount,
        },
        {
          key: "sale_extras_enabled",
          title: "Sale-time extras from 10:00",
          description:
            'Off: from 10:00 the home page keeps its current look. On: adds "Up to X% off", the "ends at midnight" countdown, quick links, the Top deals row, "Up to X%" under the category circles, the discount filter and sort, and "Only X left". Badges show "-25%" instead of "-25% off".',
          on: data.sale_extras_enabled,
        },
      ]
    : [];
  return (
    <Section
      title="Offers on the site"
      intro="Switch these on or off. The site updates within a minute, no Publish needed."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading ? (
        <Loading />
      ) : (
        <Panel className="divide-y divide-border p-0">
          {rows.map((r) => (
            <div key={r.key} className="flex items-start justify-between gap-4 p-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {r.title}{" "}
                  <span
                    className={
                      r.on
                        ? "ml-1 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-semibold text-green-800 uppercase"
                        : "ml-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground uppercase"
                    }
                  >
                    {r.on ? "On" : "Off"}
                  </span>
                </p>
                <p className="mt-1 max-w-xl text-sm text-muted-foreground">{r.description}</p>
              </div>
              <Switch
                checked={r.on}
                disabled={saving !== null}
                onCheckedChange={(v) => void flip(r.key, v)}
                aria-label={r.title}
                className="mt-1 shrink-0"
              />
            </div>
          ))}
        </Panel>
      )}
    </Section>
  );
}

/** "Carts": every shopper's cart, latest first, with what's in it. */
function CartsSection() {
  const fn = useServerFn(getCarts);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-carts"],
    queryFn: () => fn(),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
  const rows = data?.rows ?? [];
  const total = rows.reduce((a, r) => a + r.value_full, 0);
  const totalFriday = rows.reduce((a, r) => a + r.value_friday, 0);
  const sum = (k: "margin_full" | "net_full" | "margin_friday" | "net_friday") =>
    rows.reduce((a, r) => a + r[k], 0);
  const marginSub = (m: number, net: number) =>
    net > 0 ? `Margin ${formatJod(m)} (${marginPct(m, net)}) if all of it sold` : undefined;
  return (
    <Section
      title="Carts"
      intro="Every shopper's cart right now, most recently active first: what's in it and what it's worth. One row per browser; the team's own visits and tests are left out."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Panel>
          <p className="text-sm text-muted-foreground">No carts yet.</p>
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="Carts" value={String(rows.length)} />
            <StatCard
              label="Went to checkout"
              value={String(rows.filter((r) => r.checkout).length)}
            />
            <StatCard
              label="Total, full price"
              value={formatJod(total)}
              sub={marginSub(sum("margin_full"), sum("net_full"))}
            />
            <StatCard
              label="Total, Friday prices"
              value={formatJod(totalFriday)}
              sub={marginSub(sum("margin_friday"), sum("net_friday"))}
            />
          </div>
          <Panel className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className={TH}>Shopper</th>
                  <th className={TH}>What's in the cart</th>
                  <th className={THR}>Value</th>
                  <th className={THR}>At Friday prices</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.session} className={TR}>
                    <td className={`${TD} min-w-[150px]`}>
                      <p className="font-medium">Shopper {i + 1}</p>
                      <SourceName
                        source={r.utm_source}
                        medium={r.utm_source ? r.utm_medium : r.referrer}
                      />
                      <p className="text-xs text-muted-foreground">
                        Last active {fmtDate(r.last_at, true)}
                        {r.checkout ? ", went to checkout" : ""}
                      </p>
                    </td>
                    <td className={`${TD} min-w-[220px]`}>
                      <CartItems items={r.items} units={r.units} />
                    </td>
                    <td className={TDR}>{formatJod(r.value_full)}</td>
                    <td className={TDR}>{formatJod(r.value_friday)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
          <Note>
            Value is quantity x the regular price; &quot;At Friday prices&quot; uses the planned
            sale prices. Items taken out of a cart are still counted. A cart that went to checkout
            shows what was in it at checkout, plus anything added after.
          </Note>
        </>
      )}
    </Section>
  );
}

/** First three products, the rest behind "and N more". */
function CartItems({
  items,
  units,
}: {
  items: Array<{ title: string; qty: number }>;
  units: number;
}) {
  const line = (it: { title: string; qty: number }, k: number) => (
    <li key={k}>
      {it.qty > 1 ? `${it.qty} x ` : ""}
      {it.title}
    </li>
  );
  const head = items.slice(0, 3);
  const rest = items.slice(3);
  return (
    <div>
      <p className="text-xs text-muted-foreground">
        {units} {units === 1 ? "item" : "items"}
      </p>
      <ul className="mt-0.5 space-y-0.5">{head.map(line)}</ul>
      {rest.length > 0 && (
        <details className="mt-0.5">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            and {rest.length} more
          </summary>
          <ul className="mt-0.5 space-y-0.5">{rest.map((it, k) => line(it, k + 3))}</ul>
        </details>
      )}
    </div>
  );
}

function TopAddedSection() {
  const [range, setRange] = useState<"today" | "launch">("today");
  const { data, isLoading, error } = useTopAdded(range);
  const rows = data?.rows ?? [];
  return (
    <Section
      title="Most added to cart"
      intro="The products people put in their cart most, with what those carts are worth at full price. Shows what people want before prices drop."
      actions={
        <Toggle
          value={range}
          onChange={setRange}
          options={[
            { key: "today", label: "Today" },
            { key: "launch", label: "Since launch" },
          ]}
        />
      }
    >
      {data && !error ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard
            label="Cart value, full price"
            value={fmtMoney(data.totals.valueFull)}
            sub="everything added, before discounts"
          />
          <StatCard label="Times added" value={fmtNum(data.totals.adds)} sub="add to cart taps" />
          <StatCard
            label="Visits that added"
            value={fmtNum(data.totals.people)}
            sub="one browser tab session each"
          />
          <StatCard
            label="Average cart per visit"
            value={data.totals.people ? fmtMoney(data.totals.valueFull / data.totals.people) : "–"}
            sub="full price, visits that added"
          />
        </div>
      ) : null}
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading ? (
        <Loading />
      ) : (
        <Panel className="overflow-x-auto p-0">
          {rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              Nothing added to a cart in this time yet.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className={TH}>Product</th>
                  <th className={THR}>Times added</th>
                  <th className={`${THR} hidden sm:table-cell`}>Visits</th>
                  <th className={THR}>Full value</th>
                  <th className={`${TH} hidden sm:table-cell`}>Most came from</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.product} className={TR}>
                    <td className={`${TD} font-medium`}>
                      {r.handle ? (
                        <a
                          href={`/product/${r.handle}`}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:underline"
                        >
                          {r.product}
                        </a>
                      ) : (
                        r.product
                      )}
                      <span className="mt-0.5 block text-xs font-normal sm:hidden">
                        <SourceName source={r.top_source} medium={null} />
                      </span>
                    </td>
                    <td className={TDR}>{fmtNum(r.adds)}</td>
                    <td className={`${TDR} hidden sm:table-cell`}>{fmtNum(r.people)}</td>
                    <td className={TDR}>{fmtMoney(r.value_full)}</td>
                    <td className={`${TD} hidden sm:table-cell`}>
                      <SourceName source={r.top_source} medium={null} />{" "}
                      <span className="text-xs whitespace-nowrap text-muted-foreground">
                        ({fmtNum(r.top_source_adds)} adds)
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      <Note>
        From this site&apos;s own tracking. Full value = quantity x the regular price, even after
        the sale prices are set; items removed from a cart later still count. A visit is one browser
        tab session, so one person who comes back counts again. &quot;Most came from&quot; is where
        most of those visits first came from. Test visits (tags claude-qa or test) are left out.
        {data && <> Since {fmtRange({ since: data.since, until: new Date().toISOString() })}.</>}
      </Note>
    </Section>
  );
}

/** Phone and tablet: one card per source. Desktop: one table. */
type SourceGroup = {
  name: string;
  kind: SourceKind;
  tags: string[];
  sessions: number;
  product_views: number;
  cart_sessions: number;
  checkout_sessions: number;
  orders: number;
  revenue: number;
  new_customers: number;
};

/**
 * One row per friendly name (e.g. both "Direct or unknown" rows become one).
 * Free or unknown sources that never got a cart or an order are folded into a
 * single "Other" row that opens to list them. Paid ads always get their own row.
 */
function groupSources(rows: SourceRow[]): { main: SourceGroup[]; other: SourceGroup[] } {
  const groups = new Map<string, SourceGroup>();
  for (const r of rows) {
    const l = describeSource(r.utm_source, r.utm_medium);
    const k = `${l.name}|${l.kind}`;
    let g = groups.get(k);
    if (!g) {
      g = {
        name: l.name,
        kind: l.kind,
        tags: [],
        sessions: 0,
        product_views: 0,
        cart_sessions: 0,
        checkout_sessions: 0,
        orders: 0,
        revenue: 0,
        new_customers: 0,
      };
      groups.set(k, g);
    }
    if (l.raw && !g.tags.includes(l.raw)) g.tags.push(l.raw);
    g.sessions += r.sessions;
    g.product_views += r.product_views;
    g.cart_sessions += r.cart_sessions;
    g.checkout_sessions += r.checkout_sessions;
    g.orders += r.orders;
    g.revenue += r.revenue;
    g.new_customers += r.new_customers;
  }
  const all = [...groups.values()].sort((a, b) => b.revenue - a.revenue || b.sessions - a.sessions);
  const small = (g: SourceGroup) => g.kind !== "paid" && g.cart_sessions === 0 && g.orders === 0;
  return { main: all.filter((g) => !small(g)), other: all.filter(small) };
}

function sumGroups(name: string, list: SourceGroup[]): SourceGroup {
  return list.reduce<SourceGroup>(
    (t, g) => ({
      ...t,
      sessions: t.sessions + g.sessions,
      product_views: t.product_views + g.product_views,
      cart_sessions: t.cart_sessions + g.cart_sessions,
      checkout_sessions: t.checkout_sessions + g.checkout_sessions,
      orders: t.orders + g.orders,
      revenue: t.revenue + g.revenue,
      new_customers: t.new_customers + g.new_customers,
    }),
    {
      name,
      kind: "unknown",
      tags: [],
      sessions: 0,
      product_views: 0,
      cart_sessions: 0,
      checkout_sessions: 0,
      orders: 0,
      revenue: 0,
      new_customers: 0,
    },
  );
}

function GroupName({ g, isOther }: { g: SourceGroup; isOther?: boolean | undefined }) {
  return (
    <span className="inline-block min-w-0 align-top">
      <span className="font-medium" title={g.tags.join(", ") || undefined}>
        {g.name}
      </span>{" "}
      {!isOther && <KindTag kind={g.kind} />}
    </span>
  );
}

function SourcesList({ rows, currency }: { rows: SourceRow[]; currency: string }) {
  const [showOther, setShowOther] = useState(false);
  if (rows.length === 0) {
    return (
      <Panel>
        <p className="p-4 text-center text-sm text-muted-foreground">No visits in this time yet.</p>
      </Panel>
    );
  }
  const { main, other } = groupSources(rows);
  const otherRow =
    other.length > 0
      ? sumGroups(
          `Other (${other.length} small source${other.length === 1 ? "" : "s"}, no carts yet)`,
          other,
        )
      : null;
  const toggle = otherRow ? (
    <button
      type="button"
      onClick={() => setShowOther((v) => !v)}
      className="ml-1 text-xs text-muted-foreground underline hover:text-foreground"
    >
      {showOther ? "Hide" : "Show"}
    </button>
  ) : null;
  const visible: Array<{ g: SourceGroup; isOther?: boolean; sub?: boolean }> = [
    ...main.map((g) => ({ g })),
    ...(otherRow ? [{ g: otherRow, isOther: true }] : []),
    ...(showOther ? other.map((g) => ({ g, sub: true })) : []),
  ];
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:hidden">
        {visible.map(({ g, isOther, sub }) => (
          <Panel key={`${g.name}|${g.kind}|${sub ? "s" : ""}`} className={sub ? "opacity-80" : ""}>
            <GroupName g={g} isOther={isOther} />
            {isOther && toggle}
            <dl className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2 text-sm">
              <Fig label="Visits" value={fmtNum(g.sessions)} />
              <Fig label="Added to cart" value={fmtNum(g.cart_sessions)} />
              <Fig label="Orders" value={fmtNum(g.orders)} />
              {g.orders > 0 && <Fig label="Sales" value={fmtMoney(g.revenue, currency)} />}
            </dl>
          </Panel>
        ))}
      </div>
      <Panel className="hidden overflow-x-auto p-0 lg:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left">
              <th className={TH}>Came from</th>
              <th className={THR}>Visits</th>
              <th className={THR}>Viewed a product</th>
              <th className={THR}>Added to cart</th>
              <th className={THR}>Went to checkout</th>
              <th className={THR}>Orders</th>
              <th className={THR}>Sales</th>
              <th className={THR}>New customers</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ g, isOther, sub }) => (
              <tr
                key={`${g.name}|${g.kind}|${sub ? "s" : ""}`}
                className={`${TR} ${sub ? "text-muted-foreground" : ""}`}
              >
                <td className={`${TD} ${sub ? "pl-8 sm:pl-10" : ""}`}>
                  <GroupName g={g} isOther={isOther} />
                  {isOther && toggle}
                </td>
                <td className={TDR}>{fmtNum(g.sessions)}</td>
                <td className={TDR}>{fmtNum(g.product_views)}</td>
                <td className={TDR}>{fmtNum(g.cart_sessions)}</td>
                <td className={TDR}>{fmtNum(g.checkout_sessions)}</td>
                <td className={TDR}>{fmtNum(g.orders)}</td>
                <td className={TDR}>{g.orders > 0 ? fmtMoney(g.revenue, currency) : "–"}</td>
                <td className={TDR}>{g.orders > 0 ? fmtNum(g.new_customers) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </>
  );
}

/** Orders in Shopify admin (store drynksapp), for the order links on visitors. */
const SHOPIFY_ADMIN_ORDERS = "https://admin.shopify.com/store/drynksapp/orders";

/** Visitors (one per browser) and how many times each came, from the anonymous visitor ID. */
function VisitorsSection({ range }: { range: Range }) {
  const fn = useServerFn(getVisitors);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-visitors", range],
    queryFn: () => fn({ data: range }),
    staleTime: 30_000,
    retry: 1,
  });
  const t = data?.totals;
  return (
    <Section
      title="Visitors who came back"
      intro="One visitor = one browser, however many times it comes. Shows whether people return before they buy, and how often."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data || !t ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              label="Visitors"
              value={fmtNum(t.visitors)}
              sub={`one browser each, ${fmtNum(t.visits)} visits between them`}
            />
            <StatCard
              label="Came back"
              value={fmtNum(t.returning)}
              sub={`visited more than once (${fmtPct(t.returning, t.visitors)})`}
            />
            <StatCard
              label="Added to cart"
              value={fmtNum(t.carted)}
              sub={`visitors. ${fmtNum(t.returningCarted)} of them came back`}
            />
            <StatCard
              label="Went to checkout"
              value={fmtNum(t.checkedOut)}
              sub={`visitors. ${fmtNum(t.returningCheckedOut)} of them came back`}
            />
          </div>
          <Panel>
            <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
              How many times visitors came
            </p>
            <div className="mt-2 grid grid-cols-4 gap-2 text-sm">
              {data.byVisits.map((b) => (
                <div key={b.label}>
                  <p className="font-display text-lg tabular-nums">{fmtNum(b.count)}</p>
                  <p className="text-xs text-muted-foreground">{b.label}</p>
                </div>
              ))}
            </div>
          </Panel>
          <OrdersByVisits orders={data.orders} />
          <Panel className="overflow-x-auto p-0">
            {data.rows.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">
                No visitors with an ID yet. Counting starts once this update is published.
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th className={TH}>Visitor</th>
                    <th className={THR}>Visits</th>
                    <th className={`${TH} hidden sm:table-cell`}>First came from</th>
                    <th className={`${TH} hidden sm:table-cell`}>First visit</th>
                    <th className={`${TH} hidden sm:table-cell`}>Last visit</th>
                    <th className={`${THR} hidden sm:table-cell`}>Added to cart</th>
                    <th className={`${TH} hidden sm:table-cell`}>Went to checkout</th>
                    <th className={THR}>Ordered</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.visitor_id} className={TR}>
                      <td className={`${TD} whitespace-nowrap`}>
                        <span className="font-mono text-xs" title={r.visitor_id}>
                          #{r.visitor_id.slice(0, 6)}
                        </span>
                        {r.orderList.length > 0 && (
                          <span className="block text-sm whitespace-normal">
                            <span className="font-medium">{r.customer ?? "Customer"}</span>{" "}
                            {r.orderList.map((o, i) => (
                              <span key={o.id}>
                                {i > 0 && ", "}
                                <a
                                  href={`${SHOPIFY_ADMIN_ORDERS}/${o.id}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-xs text-muted-foreground underline hover:text-foreground"
                                >
                                  {o.name}
                                </a>
                              </span>
                            ))}
                          </span>
                        )}
                        <span className="mt-0.5 block text-xs whitespace-normal sm:hidden">
                          <SourceName source={r.utm_source} medium={r.utm_medium} />
                          <span className="block text-muted-foreground">
                            Last visit {fmtDate(r.last_seen, true)}
                            {r.adds ? ` · added to cart ${fmtNum(r.adds)}x` : ""}
                          </span>
                        </span>
                      </td>
                      <td className={`${TDR} font-medium`}>{fmtNum(r.visits)}</td>
                      <td className={`${TD} hidden sm:table-cell`}>
                        <SourceName source={r.utm_source} medium={r.utm_medium} />
                      </td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>
                        {fmtDate(r.first_seen, true)}
                      </td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>
                        {fmtDate(r.last_seen, true)}
                      </td>
                      <td className={`${TDR} hidden sm:table-cell`}>
                        {r.adds ? `${fmtNum(r.adds)}x` : "–"}
                      </td>
                      <td className={`${TD} hidden sm:table-cell`}>
                        {r.checked_out ? "Yes" : "–"}
                      </td>
                      <td className={TDR}>
                        {r.orders
                          ? `${r.orders > 1 ? `${fmtNum(r.orders)}, ` : ""}${fmtMoney(r.sales)}`
                          : "–"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
          <Note>
            Each visitor gets a random number the first time they open the site (no name or email),
            kept in their browser for 400 days. It is per browser: a phone and a laptop are two
            visitors, and so are the Fyxx app and Safari on the same phone; clearing cookies or a
            private window starts a new one. Counting started on 23 Nov 2026, so earlier visits
            aren&apos;t included. Orders are paid orders through this site&apos;s checkout
            (cancelled ones left out), matched to the visitor by the same ID on the cart. Visitors
            who ordered show the customer&apos;s first name and last initial, with a link to the
            order in Shopify. The table lists the 100 visitors with the most visits. Team visits and
            test tags are left out.
          </Note>
        </>
      )}
    </Section>
  );
}

type VisitorOrders = Awaited<ReturnType<typeof getVisitors>>["orders"];

/** Orders from visitors on their first visit vs visitors who came back first. */
function OrdersByVisits({ orders: o }: { orders: VisitorOrders }) {
  const cols = [
    {
      label: "Ordered on their first visit",
      orders: o.first.orders,
      sales: o.first.sales,
      sub: "",
    },
    {
      label: "Came back, then ordered",
      orders: o.returning.orders,
      sales: o.returning.sales,
      sub: o.returning.orders
        ? `${o.returning.avgVisits.toFixed(1)} visits on average before ordering`
        : "",
    },
    {
      label: "Not known",
      orders: o.unknown.orders,
      sales: o.unknown.sales,
      sub: "cart made before 23 Nov, or tracking was off",
    },
  ];
  return (
    <Panel>
      <p className="text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
        Orders: first visit or came back
      </p>
      {o.shopify !== "ok" ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Orders from Shopify can&apos;t be read right now.
        </p>
      ) : (
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {cols.map((c) => (
            <div key={c.label}>
              <p className="text-xs text-muted-foreground">{c.label}</p>
              <p className="font-display text-lg tabular-nums">
                {fmtNum(c.orders)} order{c.orders === 1 ? "" : "s"} · {fmtMoney(c.sales)}
              </p>
              {c.sub && <p className="text-xs text-muted-foreground">{c.sub}</p>}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

/** Status pill for an order: cancelled first, then Shopify's payment status. */
function OrderStatus({ cancelled, status }: { cancelled: boolean; status: string | null }) {
  const s = (status ?? "").toUpperCase();
  const [label, cls] = cancelled
    ? ["Cancelled", "bg-red-100 text-red-800"]
    : s === "PAID"
      ? ["Payment received", "bg-green-100 text-green-800"]
      : s === "REFUNDED"
        ? ["Refunded", "bg-red-100 text-red-800"]
        : s === "PARTIALLY_REFUNDED"
          ? ["Partly refunded", "bg-amber-100 text-amber-900"]
          : s === "PENDING" || s === "AUTHORIZED" || s === "PARTIALLY_PAID"
            ? ["Not paid yet", "bg-secondary text-muted-foreground"]
            : [
                s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : "Unknown",
                "bg-secondary text-muted-foreground",
              ];
  return (
    <span
      className={`inline-block rounded-full px-2 py-px text-[11px] font-semibold whitespace-nowrap ${cls}`}
    >
      {label}
    </span>
  );
}

/** Every order (this site's checkout and myfyxx.com after a visit), cancelled and refunded included. */
function OrdersSection({ range }: { range: Range }) {
  const fn = useServerFn(getOrdersList);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-orders-list", range],
    queryFn: () => fn({ data: range }),
    staleTime: 30_000,
    retry: 1,
  });
  const rows = data?.rows ?? [];
  const cancelled = rows.filter((r) => r.cancelled).length;
  const refunded = rows.filter(
    (r) => !r.cancelled && /REFUNDED/i.test(r.financialStatus ?? ""),
  ).length;
  return (
    <Section
      title="All orders"
      intro="Every order from Friday visitors, newest first, with who ordered, where they came from and the order's status. Cancelled and refunded orders are listed too, so nothing is missed."
    >
      {error ? (
        <ErrorBox error={error} />
      ) : isLoading || !data ? (
        <Loading />
      ) : data.status !== "ok" ? (
        <p className="text-sm text-muted-foreground">
          Orders from Shopify can&apos;t be read right now{data.message ? `: ${data.message}` : "."}
        </p>
      ) : (
        <>
          <p className="text-sm">
            {fmtNum(rows.length)} order{rows.length === 1 ? "" : "s"}
            {cancelled > 0 && <> · {fmtNum(cancelled)} cancelled</>}
            {refunded > 0 && <> · {fmtNum(refunded)} refunded</>}
          </p>
          <Panel className="overflow-x-auto p-0">
            {rows.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">
                No orders in this time yet.
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th className={TH}>Order</th>
                    <th className={`${TH} hidden sm:table-cell`}>Customer</th>
                    <th className={`${TH} hidden lg:table-cell`}>Where</th>
                    <th className={`${TH} hidden sm:table-cell`}>Came from</th>
                    <th className={`${THR} hidden lg:table-cell`}>Visits before</th>
                    <th className={THR}>Total</th>
                    <th className={TH}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.id}
                      className={`${TR} ${r.cancelled ? "text-muted-foreground" : ""}`}
                    >
                      <td className={TD}>
                        <a
                          href={`${SHOPIFY_ADMIN_ORDERS}/${r.id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium underline hover:no-underline"
                        >
                          {r.name}
                        </a>
                        <span className="block text-xs text-muted-foreground">
                          {fmtDate(r.createdAt, true)}
                        </span>
                        <span className="block text-xs sm:hidden">
                          {r.customer ?? "Customer"}
                          {r.isFirstOrder ? " · new customer" : ""}
                        </span>
                        <span className="block text-xs whitespace-normal sm:hidden">
                          <SourceName source={r.source} medium={r.medium} />
                        </span>
                        <span className="block text-xs text-muted-foreground lg:hidden">
                          {r.where === "site" ? "This site's checkout" : "Later on myfyxx.com"}
                          {r.visits
                            ? ` · ${fmtNum(r.visits)} visit${r.visits === 1 ? "" : "s"} before`
                            : ""}
                        </span>
                      </td>
                      <td className={`${TD} hidden sm:table-cell`}>
                        {r.customer ?? "Customer"}
                        {r.isFirstOrder && (
                          <span className="block text-xs text-muted-foreground">new customer</span>
                        )}
                      </td>
                      <td className={`${TD} hidden lg:table-cell`}>
                        {r.where === "site" ? "This site's checkout" : "Later on myfyxx.com"}
                      </td>
                      <td className={`${TD} hidden sm:table-cell`}>
                        <SourceName source={r.source} medium={r.medium} />
                      </td>
                      <td className={`${TDR} hidden lg:table-cell`}>
                        {r.visits ? fmtNum(r.visits) : "–"}
                      </td>
                      <td className={`${TDR} ${r.cancelled ? "line-through" : ""}`}>
                        {fmtMoney(r.total, r.currency)}
                      </td>
                      <td className={TD}>
                        <OrderStatus cancelled={r.cancelled} status={r.financialStatus} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
          <Note>
            &quot;This site&apos;s checkout&quot;: ordered through the Fyxx Friday cart. &quot;Later
            on myfyxx.com&quot;: ordered on the website within 30 days of a visit. The order number
            opens the order in Shopify. Visits before: how many times that browser came to the site
            before ordering (counted from 23 Nov). Cancelled orders are crossed out here and left
            out of the totals above; refunded orders are still counted in the totals above, as
            before.
          </Note>
        </>
      )}
    </Section>
  );
}
