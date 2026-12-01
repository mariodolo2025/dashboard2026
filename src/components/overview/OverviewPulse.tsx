// =============================================================================
// Overview — "Pulse of the month" (Mario, 1-Dec-2026, alternative 11)
// =============================================================================
// The front page no longer computes its own sales, ROAS or attribution. Every
// figure is read from the source a trusted tab already uses, on the same base:
//   • B2C sales, MER, spend, CAC, attribution  → advertising_dashboard (Advertising)
//   • orders, AOV, product families, markets    → ecommerce_dashboard (E-commerce)
//   • DDP cost per order by country             → ddp_markets_dashboard (DDP Markets)
//   • Meta spend by delivery country            → meta_ads_country_daily (as DDP Markets)
//   • B2B / Web shipped and open orders         → the Unleashed rows this page already loads
//   • stock value and stock risk                → AIM 2026 valuation history + KPI cache
// It replaces "Total Sales" (Shopify with tax + B2B without GST + unshipped
// orders) and "Shopify vs Meta Attribution" (US conversion value summed in USD).
// Plan and audit: docs/PORTADA-2026-ALTERNATIVAS.md.
// =============================================================================

import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { format } from 'date-fns';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { fetchDashboardData, fetchValuationHistory } from '@/lib/aim2026/api';
import type { SKURow, StockValuationHistoryRecord } from '@/lib/aim2026/types';
import type { AdvertisingDashboard } from '@/components/advertising/types';

export interface OverviewUnleashedRow {
  orderDate: Date;
  subTotal: number;
  channel: string;
  status: string;
  warehouse: string;
}

interface Props {
  dateRange: { from?: Date; to?: Date } | undefined;
  /** Unleashed lines already filtered to the date range by the page. */
  unleashed: OverviewUnleashedRow[];
  /** Sidebar warehouse filter; 'ALL' = every warehouse. Applies to B2B and Web only. */
  activeWarehouse: string;
  onOpen: (tab: 'channel' | 'aim-2026' | 'ecommerce' | 'advertising' | 'ddp-markets') => void;
}

// ── E-commerce / DDP shapes: only the fields read here ──────────────────────
interface EcomDashboard {
  kpis: { revenue: number; orders: number; aov: number };
  market: { usa: { orders: number; revenue: number }; australia: { orders: number; revenue: number } };
  geo: Array<{ country: string; revenue: number; units: number }>;
  family: Array<{ family: string; revenue: number; pct: number }>;
}
interface DdpDashboard {
  countries: Array<{ code: string; netPerOrder: number | null; recoveryPct: number | null; matchedOrders: number }>;
}

// Same rule as the Advertising tab: past 92 days the comparison call is skipped.
const COMPARISON_MAX_DAYS = 92;

// Replaced by another SKU in Jul-2026 (memory: usa-3pl-analisis). Their past
// demand still marks them CRITICAL; an alert about them is noise.
// pending v2: read an "obsolete" flag from Unleashed instead of this list.
const DISCONTINUED_SKUS = new Set(['PSD-HD-54', 'PSD-HD-EX54', 'PSD-HD-MV58', 'EXT_EXBR54_Bundle', 'PRE_BREX54HD_SET']);

const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States', AU: 'Australia', GB: 'United Kingdom', CA: 'Canada', NZ: 'New Zealand',
  JP: 'Japan', SG: 'Singapore', CH: 'Switzerland', DE: 'Germany', DK: 'Denmark', SE: 'Sweden',
  IE: 'Ireland', NL: 'Netherlands', FR: 'France', HK: 'Hong Kong',
};

// ── formatting: whole dollars, never three decimals ─────────────────────────
const int = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 });
const aud = (v: number) => `${v < 0 ? '−' : ''}A$${int.format(Math.abs(Math.round(v)))}`;
const audShort = (v: number) =>
  Math.abs(v) >= 1_000_000 ? `A$${(v / 1_000_000).toFixed(2)}M` : Math.abs(v) >= 10_000 ? `A$${Math.round(v / 1000)}k` : aud(v);
const pct = (v: number, d = 1) => `${v.toFixed(d)}%`;
const x2 = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(2));
const change = (cur: number, prev: number | null | undefined) =>
  prev && prev !== 0 ? (cur - prev) / Math.abs(prev) * 100 : null;
const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`;

const addDays = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00`);
  d.setDate(d.getDate() + n);
  return format(d, 'yyyy-MM-dd');
};
const inclusiveDays = (from: string, to: string) =>
  Math.round((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86_400_000) + 1;

/** Paginated read: PostgREST returns at most 1,000 rows per call, silently. */
async function readAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await build(off, off + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

type Load<T> = { data: T | null; error: string | null; loading: boolean };
const idle = <T,>(): Load<T> => ({ data: null, error: null, loading: true });

export default function OverviewPulse({ dateRange, unleashed, activeWarehouse, onOpen }: Props) {
  const from = dateRange?.from ? format(dateRange.from, 'yyyy-MM-dd') : null;
  const to = dateRange?.to ? format(dateRange.to, 'yyyy-MM-dd') : null;
  const days = from && to ? inclusiveDays(from, to) : 0;
  const compare = days > 0 && days <= COMPARISON_MAX_DAYS;
  const prevTo = from ? addDays(from, -1) : null;
  const prevFrom = prevTo ? addDays(prevTo, -(days - 1)) : null;

  const [adv, setAdv] = useState<Load<{ cur: AdvertisingDashboard; prev: AdvertisingDashboard | null }>>(idle);
  const [ecom, setEcom] = useState<Load<EcomDashboard>>(idle);
  const [ddp, setDdp] = useState<Load<DdpDashboard>>(idle);
  const [spendByCountry, setSpendByCountry] = useState<Load<Map<string, number>>>(idle);
  const [valuation, setValuation] = useState<Load<StockValuationHistoryRecord[]>>(idle);
  const [aim, setAim] = useState<Load<{ rows: SKURow[]; assembled: Set<string> }>>(idle);
  const [tpl, setTpl] = useState<Load<{ units: number; skus: number; pos: number }>>(idle);

  // Range-dependent reads, fired in parallel; each section shows its own state.
  useEffect(() => {
    if (!from || !to) return;
    let cancelled = false;
    const done = <T,>(set: (l: Load<T>) => void) => ({
      ok: (data: T) => { if (!cancelled) set({ data, error: null, loading: false }); },
      fail: (e: unknown) => { if (!cancelled) set({ data: null, error: e instanceof Error ? e.message : String(e), loading: false }); },
    });
    setAdv(idle()); setEcom(idle()); setDdp(idle()); setSpendByCountry(idle());

    const advCall = (f: string, t: string) =>
      Promise.resolve(supabase.rpc('advertising_dashboard', { p_from: f, p_to: t })).then(({ data, error }) => {
        if (error) throw new Error(error.message);
        return data as AdvertisingDashboard;
      });
    const a = done(setAdv);
    Promise.all([advCall(from, to), compare && prevFrom && prevTo ? advCall(prevFrom, prevTo).catch(() => null) : Promise.resolve(null)])
      .then(([cur, prev]) => a.ok({ cur, prev })).catch(a.fail);

    const e = done(setEcom);
    Promise.resolve(supabase.rpc('ecommerce_dashboard', { p_from: from, p_to: to, p_market: 'all', p_margin: 0.45, p_granularity: 'week' }))
      .then(({ data, error }) => { if (error) throw new Error(error.message); e.ok(data as EcomDashboard); }).catch(e.fail);

    const d = done(setDdp);
    Promise.resolve(supabase.rpc('ddp_markets_dashboard', { p_from: from, p_to: to, p_country: null, p_ledger_limit: 0 }))
      .then(({ data, error }) => { if (error) throw new Error(error.message); d.ok(data as DdpDashboard); }).catch(d.fail);

    // Meta spend by delivery country, converted at each month's rate — the same
    // conversion ecommerce_dashboard and DDP Markets apply.
    const s = done(setSpendByCountry);
    Promise.all([
      readAll<{ date: string; country: string; currency: string; spend: number }>((lo, hi) =>
        supabase.from('meta_ads_country_daily').select('date, country, currency, spend')
          .gte('date', from).lte('date', to).order('date').range(lo, hi)),
      Promise.resolve(supabase.from('currency_exchange_rates').select('year, month, rate')),
    ]).then(([rows, fx]) => {
      if (fx.error) throw new Error(fx.error.message);
      const rates = new Map<string, number>();
      let latest = 0, latestKey = '';
      for (const r of fx.data ?? []) {
        const k = `${r.year}-${String(r.month).padStart(2, '0')}`;
        rates.set(k, Number(r.rate));
        if (k > latestKey) { latestKey = k; latest = Number(r.rate); }
      }
      const byCountry = new Map<string, number>();
      for (const r of rows) {
        const rate = r.currency === 'USD' ? (rates.get(String(r.date).slice(0, 7)) ?? latest) : 1;
        const code = (r.country || 'UNKNOWN').toUpperCase();
        byCountry.set(code, (byCountry.get(code) ?? 0) + Number(r.spend) * rate);
      }
      s.ok(byCountry);
    }).catch(s.fail);

    return () => { cancelled = true; };
  }, [from, to, compare, prevFrom, prevTo]);

  // Range-independent reads: the stock history (picked by date below), the AIM
  // cache (today's cover and status) and the open 3PL purchase orders.
  useEffect(() => {
    let cancelled = false;
    fetchValuationHistory(500)
      .then((h) => { if (!cancelled) setValuation({ data: h, error: null, loading: false }); })
      .catch((e) => { if (!cancelled) setValuation({ data: null, error: String(e), loading: false }); });
    fetchDashboardData()
      .then((d) => { if (!cancelled) setAim({ data: { rows: d.rows, assembled: new Set(d.assembledProductSKUs ?? []) }, error: null, loading: false }); })
      .catch((e) => { if (!cancelled) setAim({ data: null, error: String(e), loading: false }); });
    readAll<{ sku: string; order_number: string; quantity: number }>((lo, hi) =>
      supabase.from('aim2026_inbound_po_lines').select('sku, order_number, quantity').eq('stage', '3PL Transit').range(lo, hi))
      .then((rows) => {
        if (cancelled) return;
        setTpl({ data: {
          units: rows.reduce((t, r) => t + Number(r.quantity), 0),
          skus: new Set(rows.map((r) => r.sku)).size,
          pos: new Set(rows.map((r) => r.order_number)).size,
        }, error: null, loading: false });
      })
      .catch((e) => { if (!cancelled) setTpl({ data: null, error: String(e), loading: false }); });
    return () => { cancelled = true; };
  }, []);

  // ── B2B / Web from the Unleashed rows: shipped vs ordered-not-shipped ──────
  const unleashedSplit = useMemo(() => {
    const out = { b2bShipped: 0, webShipped: 0, b2bOpen: 0, webOpen: 0, openByStatus: new Map<string, number>() };
    for (const r of unleashed) {
      if (activeWarehouse !== 'ALL' && String(r.warehouse || '').trim() !== activeWarehouse) continue;
      if (r.channel !== 'B2B' && r.channel !== 'Web') continue;
      const shipped = r.status === 'Completed';
      if (r.channel === 'B2B') {
        if (shipped) out.b2bShipped += r.subTotal;
        else { out.b2bOpen += r.subTotal; out.openByStatus.set(r.status, (out.openByStatus.get(r.status) ?? 0) + r.subTotal); }
      } else if (shipped) out.webShipped += r.subTotal;
      else out.webOpen += r.subTotal;
    }
    return out;
  }, [unleashed, activeWarehouse]);

  const b = adv.data?.cur.blended ?? null;
  // Days whose spend misses a platform (Google is loaded by hand). The blended
  // MER, spend and CAC still add them up with Meta only, so the cards say so
  // instead of judging a number that is not comparable (2-Dec-2026: "3.85, below
  // target" for a day with no Google spend loaded).
  const gapDays = adv.data ? adv.data.cur.merSeries.filter((p) => !p.spendComplete).length : 0;
  const seriesDays = adv.data?.cur.merSeries.length ?? 0;
  const gapWarn = gapDays
    ? `Google spend not loaded for ${gapDays} of ${seriesDays} day${seriesDays === 1 ? '' : 's'}: those days count Meta only`
    : undefined;
  const pb = adv.data?.prev?.blended ?? null;
  const ue = adv.data?.cur.unitEconomics ?? null;
  const b2c = b?.revenueAud ?? null;
  const totalShipped = b2c !== null ? b2c + unleashedSplit.b2bShipped + unleashedSplit.webShipped : null;

  // Stock snapshots: the last one on or before the range end, and the last one
  // before the range starts (history comes newest first).
  const stock = useMemo(() => {
    const h = valuation.data;
    if (!h || !to || !from) return null;
    const cur = h.find((r) => r.snapshotDate <= to) ?? null;
    const prev = h.find((r) => r.snapshotDate < from) ?? null;
    return { cur, prev };
  }, [valuation.data, from, to]);

  const risk = useMemo(() => {
    if (!aim.data) return null;
    const { rows, assembled } = aim.data;
    const low = rows
      .filter((r) => r.abcClass === 'A' && (r.status === 'CRITICAL' || r.status === 'LOW STOCK'))
      .filter((r) => !assembled.has(r.sku) && !DISCONTINUED_SKUS.has(r.sku) && (r.productCostChina ?? 0) > 0)
      .sort((p, q) => (p.pipeline === 0 ? 0 : 1) - (q.pipeline === 0 ? 0 : 1) || (p.daysOfCover ?? 0) - (q.daysOfCover ?? 0));
    const over = rows.filter((r) => r.status === 'OVERSTOCK');
    const overValue = over.reduce((t, r) => t + r.sohMainWH * (r.productCostChina || 0), 0);
    return { low, critical: low.filter((r) => r.status === 'CRITICAL').length, overCount: over.length, overValue };
  }, [aim.data]);

  const rangeLabel = from && to ? `${format(new Date(`${from}T00:00:00`), 'd MMM yyyy')} – ${format(new Date(`${to}T00:00:00`), 'd MMM yyyy')}` : '';
  const compareLabel = compare ? `vs previous ${days} days` : 'no comparison past 92 days';
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const whNote = activeWarehouse !== 'ALL' ? ` Warehouse filter: ${activeWarehouse} (B2B and Web only).` : '';

  return (
    <div id="overview-top" className="space-y-4">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-xl font-bold">Overview</h1>
          <span className="rounded-md border bg-card px-2.5 py-1 text-sm" title="One window for the whole page: the date range in the sidebar. Deltas compare with the window of equal length just before it.">
            {rangeLabel} · AUD · {compareLabel}
          </span>
          <span className="text-[13px] text-muted-foreground" title="Refresh cadence of each source">Shopify every 15 min · Meta 3×/day · Unleashed 3×/day · Xero daily</span>
        </div>
        <div className="flex flex-wrap items-center gap-2" aria-label="Jump to a section">
          <span className="text-[13px] font-semibold text-muted-foreground">Details below:</span>
          {([['overview-markets', 'Markets'], ['overview-growth', 'Growth engine'], ['overview-stock', 'Stock on its way']] as const).map(([id, label]) => (
            <button key={id} type="button" onClick={() => jump(id)} className="rounded-full border border-blue-200 bg-card px-3.5 py-1.5 text-sm font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-900 dark:text-blue-300 dark:hover:bg-blue-950">
              {label} ↓
            </button>
          ))}
        </div>
      </div>

      {/* ── Shipped sales by channel ── */}
      <section className="grid grid-cols-2 overflow-hidden rounded-xl border bg-card lg:grid-cols-4" aria-label="Shipped sales by channel">
        <ChannelCell
          name="B2C · SHOPIFY" value={b2c} loading={adv.loading} error={adv.error}
          line1={b2c !== null && totalShipped ? `${pct(b2c / totalShipped * 100)} of shipped${pb ? ` · ${signed(change(b2c, pb.revenueAud) ?? 0)} vs prev.` : ''}` : ''}
          line2={ecom.data ? `${int.format(ecom.data.kpis.orders)} orders · AOV ${aud(ecom.data.kpis.aov)}` : ''}
          tip="Shopify net sales, shipping in, tax out (company base since 28 Aug). Same figure as E-commerce and Advertising."
          onClick={() => onOpen('ecommerce')} tone="b2c"
        />
        <ChannelCell
          name="B2B · UNLEASHED" value={adv.loading ? null : unleashedSplit.b2bShipped} loading={false} error={null}
          line1={totalShipped ? `${pct(unleashedSplit.b2bShipped / totalShipped * 100)} of shipped` : ''}
          line2={`${aud(unleashedSplit.b2bOpen)} ordered, not shipped`}
          tip={`Unleashed wholesale lines with status Completed, ex-GST. Not shipped yet: ${[...unleashedSplit.openByStatus].map(([k, v]) => `${k} ${aud(v)}`).join(' · ') || 'none'}.${whNote}`}
          onClick={() => onOpen('channel')}
        />
        <ChannelCell
          name="WEB · UNLEASHED" value={adv.loading ? null : unleashedSplit.webShipped} loading={false} error={null}
          line1={totalShipped ? `${pct(unleashedSplit.webShipped / totalShipped * 100)} of shipped` : ''}
          line2="Dolo and Artisan Barista sites"
          tip={`Orders from the dolo-, artisanbarista- and pesado-onlinesale customers in Unleashed, Completed, ex-GST. Not shipped yet: ${aud(unleashedSplit.webOpen)}.${whNote}`}
          onClick={() => onOpen('channel')}
        />
        <ChannelCell
          name="TOTAL SHIPPED" value={totalShipped} loading={adv.loading} error={adv.error}
          line1="ex-GST · one base for every channel" line2="Showroom sales not included"
          tip="B2C + B2B + Web shipped. Replaces the old Total Sales, which added Shopify with tax to B2B without GST and counted unshipped orders."
          tone="total"
        />
      </section>

      {/* ── Headline cards ── */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-label="Headline figures">
        <HeadCard label="MER · Meta + Google" onClick={() => jump('overview-growth')} link="Growth engine ↓"
          tip={`B2C net sales ÷ ad spend (Meta + Google), Advertising tab. Breakeven and target: ${ue ? `${ue.source} (month ${ue.month})` : "Juan's unit-economics workbook"}.`}
          value={b ? x2(b.mer) : null} loading={adv.loading} error={adv.error}
          delta={b && ue?.targetMer != null ? `${b.mer >= ue.targetMer ? 'At or above' : b.mer >= ue.breakevenMer ? 'Below' : 'Under breakeven,'} target ${x2(ue.targetMer)} (${ue.month} plan)${pb ? ` · prev. ${x2(pb.mer)}` : ''}` : pb ? `prev. ${x2(pb.mer)}` : ''}
          good={b && ue && !gapDays ? b.mer >= (ue.targetMer ?? ue.breakevenMer) : undefined}
          warn={gapWarn}
          extra={b && ue ? <MerGauge mer={b.mer} breakeven={ue.breakevenMer} target={ue.targetMer} /> : null}
        />
        <HeadCard label="Ad spend" onClick={() => jump('overview-growth')} link="Growth engine ↓"
          tip="Meta (API) + Google (CSV loaded by hand). Advertising tab."
          value={b ? aud(b.spendAud) : null} loading={adv.loading} error={adv.error}
          delta={b && pb ? `${signed(change(b.spendAud, pb.spendAud) ?? 0)} vs prev.` : ''}
          sub={adv.data ? adv.data.cur.channels.map((c) => `${c.label} ${int.format(Math.round(c.spendAud))}`).join(' · ') : ''}
          warn={gapWarn}
        />
        <HeadCard label="New-customer CAC" onClick={() => jump('overview-growth')} link="Growth engine ↓"
          tip="Ad spend (Meta + Google) ÷ first-purchase orders, Advertising tab."
          value={b ? `A$${b.cacBlended.toFixed(2)}` : null} loading={adv.loading} error={adv.error}
          delta={b && pb ? `${signed(change(b.cacBlended, pb.cacBlended) ?? 0)} vs prev. (A$${pb.cacBlended.toFixed(2)})` : ''}
          good={b && pb ? b.cacBlended <= pb.cacBlended : undefined}
          sub={b ? `US$${b.cacBlendedUsd.toFixed(2)} · ${int.format(b.newCustomerOrders)} new customers` : ''}
          warn={gapWarn}
        />
        <HeadCard label="Stock value" onClick={() => jump('overview-stock')} link="Stock on its way ↓"
          tip="AIM 2026 Stock Valuation at the Default Purchase Price (paid in China, no freight): the last snapshot on or before the range end, vs the last one before the range starts."
          value={stock?.cur ? audShort(stock.cur.totalInventory) : null} loading={valuation.loading} error={valuation.error}
          delta={stock?.cur && stock.prev ? `${signed(change(stock.cur.totalInventory, stock.prev.totalInventory) ?? 0)} vs ${format(new Date(`${stock.prev.snapshotDate}T00:00:00`), 'd MMM')}` : ''}
          good={stock?.cur && stock.prev ? stock.cur.totalInventory <= stock.prev.totalInventory : undefined}
          sub={risk ? `${risk.low.length} A-class SKUs running low` : ''}
        />
      </section>

      {/* ── Daily sales + product families ── */}
      <section className="grid gap-4 lg:grid-cols-3" aria-label="Daily sales and product mix">
        <div className="rounded-lg border bg-card p-4 lg:col-span-2">
          <h2 className="mb-3 text-[15px] font-semibold" title="B2C net sales per Brisbane day, shipping in, tax out. Advertising merSeries.">B2C net sales per day</h2>
          {adv.data ? <DailyBars values={adv.data.cur.merSeries.map((p) => ({ d: p.d, v: p.revenueAud }))} /> : <SectionState s={adv} />}
        </div>
        <div className="rounded-lg border bg-card p-4">
          <h2 className="mb-3 text-[15px] font-semibold" title="Share of B2C net sales by product family, E-commerce tab.">B2C by product family</h2>
          {ecom.data ? (
            <div className="space-y-2">
              {ecom.data.family.slice(0, 6).map((f) => (
                <BarRow key={f.family} label={f.family} right={pct(f.pct)} share={f.pct / Math.max(...ecom.data!.family.map((x) => x.pct))} color="bg-teal-700" />
              ))}
            </div>
          ) : <SectionState s={ecom} />}
        </div>
      </section>

      {/* ── Markets ── */}
      <Section id="overview-markets" title="Markets" subtitle="B2C net sales by shipping country · Meta MER by delivery country"
        links={[['Open E-commerce', () => onOpen('ecommerce')], ['Open DDP Markets', () => onOpen('ddp-markets')]]} onTop={() => jump('overview-top')}>
        {ecom.data ? (
          <Markets ecom={ecom.data} ddp={ddp.data} spend={spendByCountry.data} breakeven={ue?.breakevenMer ?? null} target={ue?.targetMer ?? null} />
        ) : <SectionState s={ecom} />}
      </Section>

      {/* ── Growth engine ── */}
      <Section id="overview-growth" title="Growth engine" subtitle="Meta + Google · new customers · attribution"
        links={[['Open Advertising', () => onOpen('advertising')]]} onTop={() => jump('overview-top')}>
        {adv.data && b ? <Growth data={adv.data.cur} prev={adv.data.prev} /> : <SectionState s={adv} />}
      </Section>

      {/* ── Stock on its way ── */}
      <Section id="overview-stock" title="Stock on its way"
        subtitle={stock?.cur ? `${format(new Date(`${stock.cur.snapshotDate}T00:00:00`), 'd MMM yyyy')} · ${aud(stock.cur.totalInventory)} at the Default Purchase Price` : 'AIM 2026 valuation'}
        links={[['Open AIM 2026', () => onOpen('aim-2026')]]} onTop={() => jump('overview-top')}>
        {stock?.cur ? <Stock snap={stock.cur} risk={risk} tpl={tpl.data} aimState={aim} /> : <SectionState s={valuation} />}
      </Section>
    </div>
  );
}

// ── building blocks ─────────────────────────────────────────────────────────

function SectionState({ s }: { s: { loading: boolean; error: string | null } }) {
  if (s.loading) return <p className="py-6 text-sm text-muted-foreground">Loading…</p>;
  return <p className="py-6 text-sm text-red-600">Couldn&apos;t load this block{s.error ? `: ${s.error}` : ''}.</p>;
}

function ChannelCell({ name, value, loading, error, line1, line2, tip, onClick, tone }: {
  name: string; value: number | null; loading: boolean; error: string | null; line1: string; line2: string; tip: string;
  onClick?: () => void; tone?: 'b2c' | 'total';
}) {
  const body = (
    <>
      <span className="text-[13px] font-bold tracking-wide">{name}</span>
      <span className="text-3xl font-bold tabular-nums">{loading ? '…' : error ? '—' : value === null ? '…' : aud(value)}</span>
      <span className={cn('text-[13px] font-semibold', tone === 'total' ? 'text-slate-200' : 'text-muted-foreground')}>{line1}</span>
      <span className={cn('text-[13px]', tone === 'total' ? 'text-slate-300' : 'text-muted-foreground')}>{line2}</span>
    </>
  );
  const cls = cn('flex flex-col gap-1.5 border-r p-4 text-left last:border-r-0',
    tone === 'b2c' && 'bg-blue-50 text-blue-950 dark:bg-blue-950/40 dark:text-blue-100',
    tone === 'total' && 'bg-slate-900 text-white dark:bg-slate-800');
  return onClick
    ? <button type="button" onClick={onClick} className={cn(cls, 'hover:brightness-95')} title={tip}>{body}</button>
    : <div className={cls} title={tip}>{body}</div>;
}

function HeadCard({ label, value, delta, sub, tip, loading, error, good, extra, onClick, link, warn }: {
  label: string; value: string | null; delta?: string; sub?: string; tip: string; loading: boolean; error: string | null;
  good?: boolean; extra?: ReactNode; onClick: () => void; link: string; warn?: string;
}) {
  return (
    <button type="button" onClick={onClick} title={tip} className="flex flex-col gap-1.5 rounded-lg border bg-card p-4 text-left hover:border-blue-300">
      <span className="text-[13px] font-semibold text-muted-foreground">{label}</span>
      <span className="text-3xl font-bold tabular-nums">{loading ? '…' : error ? '—' : value ?? '—'}</span>
      {delta ? <span className={cn('text-[13px] font-semibold', good === true && 'text-emerald-700 dark:text-emerald-400', good === false && 'text-amber-700 dark:text-amber-400')}>{delta}</span> : null}
      {extra}
      {sub ? <span className="text-[13px] text-muted-foreground">{sub}</span> : null}
      {warn ? <span className="rounded bg-amber-50 px-2 py-1 text-[13px] font-medium text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">{warn}</span> : null}
      <span className="text-[13px] font-semibold text-blue-700 dark:text-blue-300">{link}</span>
    </button>
  );
}

/** Scale 0–4: the bar is the MER, red tick = breakeven, orange tick = target. */
function MerGauge({ mer, breakeven, target }: { mer: number; breakeven: number; target: number | null }) {
  const at = (v: number) => `${Math.min(100, v / 4 * 100)}%`;
  return (
    <div className="relative mt-1 h-2 rounded bg-muted" aria-hidden="true">
      <div className="absolute inset-y-0 left-0 rounded bg-blue-700" style={{ width: at(mer) }} />
      <div className="absolute -top-1 h-4 w-0.5 bg-red-700" style={{ left: at(breakeven) }} />
      {target != null && <div className="absolute -top-1 h-4 w-0.5 bg-orange-600" style={{ left: at(target) }} />}
    </div>
  );
}

/** A round axis top and step for `max` split in about `ticks` parts (1-2-2.5-5 steps). */
function niceAxis(max: number, ticks = 4): { top: number; step: number } {
  if (!(max > 0)) return { top: 1, step: 0.25 };
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { top: Math.ceil(max / step) * step, step };
}

const dayLabel = (d: string) => format(new Date(`${d}T00:00:00`), 'd MMM');

/**
 * Bar chart with a value axis on the left (ticks + gridlines) and dates below,
 * so a bar's height reads without hovering (Mario, 2-Dec-2026). Reference lines
 * (breakeven, target) are drawn at their value on the same axis.
 */
function AxisBars({ points, top, step, unit, fmt, barClass, refs = [], height = 192 }: {
  points: Array<{ d: string; v: number | null; tip: string }>;
  top: number; step: number; unit: string;
  fmt: (v: number) => string;
  barClass: (v: number | null, d: string) => string;
  refs?: Array<{ v: number; cls: string }>;
  height?: number;
}) {
  const ticks: number[] = [];
  for (let t = 0; t <= top + step / 1000; t += step) ticks.push(Math.round(t * 1000) / 1000);
  const at = (v: number) => `${Math.min(100, Math.max(0, v / top * 100))}%`;
  const mid = points.length > 2 ? points[Math.floor((points.length - 1) / 2)] : null;
  return (
    <div className="grid grid-cols-[64px_1fr] gap-x-2">
      <span className="col-span-2 mb-1 text-[13px] font-semibold text-muted-foreground">{unit}</span>
      <div className="relative" style={{ height }} aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} className="absolute right-0 translate-y-1/2 text-[13px] tabular-nums text-muted-foreground" style={{ bottom: at(t) }}>{fmt(t)}</span>
        ))}
      </div>
      <div className="relative border-b border-l border-slate-400 dark:border-slate-500" style={{ height }}>
        {ticks.slice(1).map((t) => (
          <div key={t} className="absolute inset-x-0 border-t border-dashed border-slate-200 dark:border-slate-700" style={{ bottom: at(t) }} />
        ))}
        {refs.map((r) => (
          <div key={r.v} className={cn('absolute inset-x-0 z-10 h-0.5', r.cls)} style={{ bottom: at(r.v) }} />
        ))}
        <div className="absolute inset-0 flex items-end gap-[3px] px-[2px]">
          {points.map((p) => (
            <div key={p.d} className={cn('flex-1 rounded-t-sm', barClass(p.v, p.d))}
              style={{ height: p.v != null ? `${Math.max(0.5, p.v / top * 100)}%` : '0%' }} title={p.tip} />
          ))}
        </div>
      </div>
      <span />
      {points.length > 0 && (
        <div className="mt-1 flex justify-between text-[13px] text-muted-foreground">
          <span>{dayLabel(points[0].d)}</span>
          {mid && <span>{dayLabel(mid.d)}</span>}
          <span>{dayLabel(points[points.length - 1].d)}</span>
        </div>
      )}
    </div>
  );
}

function DailyBars({ values }: { values: Array<{ d: string; v: number }> }) {
  const { top, step } = niceAxis(Math.max(0, ...values.map((p) => p.v)));
  const top3 = new Set([...values].sort((p, q) => q.v - p.v).slice(0, 3).map((p) => p.d));
  const k = (v: number) => (top >= 10_000 ? `${int.format(v / 1000)}k` : int.format(v));
  return (
    <div>
      <AxisBars
        points={values.map((p) => ({ d: p.d, v: p.v, tip: `${dayLabel(p.d)} · ${aud(p.v)}` }))}
        top={top} step={step} unit="A$ per day" fmt={k} height={176}
        barClass={(_, d) => (top3.has(d) ? 'bg-blue-700' : 'bg-blue-300 dark:bg-blue-800')}
      />
      <p className="mt-1 text-right text-[13px] text-muted-foreground">Darker: the 3 best days</p>
    </div>
  );
}

function BarRow({ label, right, share, color }: { label: string; right: string; share: number; color: string }) {
  return (
    <div className="grid grid-cols-[150px_1fr_56px] items-center gap-2 text-sm">
      <span className="truncate">{label}</span>
      <div className="h-2 rounded bg-muted"><div className={cn('h-2 rounded', color)} style={{ width: `${Math.max(1, share * 100)}%` }} /></div>
      <span className="text-right tabular-nums text-muted-foreground">{right}</span>
    </div>
  );
}

function Section({ id, title, subtitle, links, onTop, children }: {
  id: string; title: string; subtitle: string; links: Array<[string, () => void]>; onTop: () => void; children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-4 space-y-4 rounded-xl border bg-card p-5" aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b pb-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="text-lg font-bold">{title}</h2>
          <span className="text-sm text-muted-foreground">{subtitle}</span>
        </div>
        <div className="flex gap-4 text-sm">
          {links.map(([label, fn]) => (
            <button key={label} type="button" onClick={fn} className="font-medium text-blue-700 hover:underline dark:text-blue-300">{label} →</button>
          ))}
          <button type="button" onClick={onTop} className="font-medium text-blue-700 hover:underline dark:text-blue-300">Top ↑</button>
        </div>
      </div>
      {children}
    </section>
  );
}

function merTone(mer: number | null, breakeven: number | null, target: number | null) {
  if (mer == null || breakeven == null) return '';
  if (mer < breakeven) return 'text-red-700 dark:text-red-400';
  if (target != null && mer >= target) return 'text-blue-700 dark:text-blue-300';
  return 'text-amber-700 dark:text-amber-400';
}

function Markets({ ecom, ddp, spend, breakeven, target }: {
  ecom: EcomDashboard; ddp: DdpDashboard | null; spend: Map<string, number> | null; breakeven: number | null; target: number | null;
}) {
  const total = ecom.kpis.revenue || 1;
  const geo = [...ecom.geo].sort((p, q) => q.revenue - p.revenue);
  const named = geo.slice(0, 5);
  const rest = geo.slice(5);
  const restRevenue = rest.reduce((t, g) => t + g.revenue, 0);
  const restSpend = spend ? rest.reduce((t, g) => t + (spend.get(g.country) ?? 0), 0) + (spend.get('UNKNOWN') ?? 0) : null;
  const ddpBy = new Map((ddp?.countries ?? []).filter((c) => c.matchedOrders > 0).map((c) => [c.code, c]));
  const shades = ['bg-blue-900 text-white', 'bg-blue-500 text-white', 'bg-blue-300', 'bg-blue-200', 'bg-blue-100', 'bg-slate-200'];
  const segments = [...named.map((g) => ({ code: g.country, revenue: g.revenue })), { code: 'Rest', revenue: restRevenue }];

  const tile = (code: string, revenue: number, sp: number | null, third: { label: string; value: string; tone?: string; tip: string }) => {
    const mer = sp && sp > 0 ? revenue / sp : null;
    const isDdp = ddpBy.has(code);
    return (
      <div key={code} className="flex flex-col gap-2 rounded-lg border p-4">
        <div className="flex items-baseline justify-between">
          <span className="font-bold">{code === 'Rest' ? 'Rest of world' : COUNTRY_NAMES[code] ?? code}</span>
          <span className={cn('rounded-full px-2.5 py-0.5 text-[13px] font-bold', isDdp ? 'bg-amber-100 text-amber-900' : 'bg-blue-100 text-blue-900')}>
            {isDdp ? 'DDP' : pct(revenue / total * 100)}
          </span>
        </div>
        <span className="text-2xl font-bold tabular-nums">{aud(revenue)}</span>
        <div className="grid grid-cols-3 gap-2 border-t pt-2 text-sm">
          <div title="Meta spend delivered in this country (meta_ads_country_daily, converted at each month's rate). Google is not split by country.">
            <div className="text-[13px] text-muted-foreground">Meta spend</div>
            <div className="font-semibold tabular-nums">{spend ? (sp ? aud(sp) : '—') : '…'}</div>
          </div>
          <div title="Net sales ÷ Meta spend for this country.">
            <div className="text-[13px] text-muted-foreground">Meta MER</div>
            <div className={cn('font-semibold tabular-nums', merTone(mer, breakeven, target))}>{code === 'Rest' ? '—' : x2(mer)}</div>
          </div>
          <div title={third.tip}>
            <div className="text-[13px] text-muted-foreground">{third.label}</div>
            <div className={cn('font-semibold tabular-nums', third.tone)}>{third.value}</div>
          </div>
        </div>
      </div>
    );
  };

  const thirdFor = (code: string, units: number) => {
    const d = ddpBy.get(code);
    if (d && d.netPerOrder != null) {
      return { label: 'DDP per order', value: `${d.netPerOrder >= 0 ? '+' : '−'}A$${Math.abs(d.netPerOrder).toFixed(2)}`,
        tone: d.netPerOrder < 0 ? 'text-red-700 dark:text-red-400' : 'text-blue-700 dark:text-blue-300',
        tip: `DDP Markets: shipping + duties charged at checkout minus label + ZONOS paid, per matched order. ${d.recoveryPct != null ? `${d.recoveryPct}% recovered.` : ''}` };
    }
    const m = code === 'US' ? ecom.market.usa : code === 'AU' ? ecom.market.australia : null;
    if (m && m.orders > 0) return { label: 'Orders · AOV', value: `${int.format(m.orders)} · ${aud(m.revenue / m.orders)}`, tip: 'Shopify orders shipped to this country (E-commerce market split).' };
    return { label: 'Units', value: int.format(units), tip: 'E-commerce geo.' };
  };

  return (
    <div className="space-y-4">
      <div className="flex h-10 overflow-hidden rounded-md border" aria-label="Share of B2C sales by market">
        {segments.map((s, i) => (
          <div key={s.code} className={cn('flex items-center overflow-hidden whitespace-nowrap px-2 text-[13px] font-semibold', shades[i])}
            style={{ width: `${s.revenue / total * 100}%` }} title={`${s.code === 'Rest' ? 'Rest of world' : COUNTRY_NAMES[s.code] ?? s.code} ${aud(s.revenue)}`}>
            {s.revenue / total > 0.04 ? `${s.code} ${pct(s.revenue / total * 100)}` : ''}
          </div>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {named.map((g) => tile(g.country, g.revenue, spend?.get(g.country) ?? null, thirdFor(g.country, g.units)))}
        {tile('Rest', restRevenue, restSpend, { label: 'Largest', value: rest.slice(0, 3).map((g) => g.country).join(' · ') || '—', tip: rest.slice(0, 3).map((g) => `${COUNTRY_NAMES[g.country] ?? g.country} ${aud(g.revenue)}`).join(', ') })}
      </div>
      {breakeven != null && (
        <div className="flex flex-wrap gap-5 text-[13px]">
          <span><strong className="text-red-700 dark:text-red-400">MER below {x2(breakeven)}</strong> loses money</span>
          {target != null && <span><strong className="text-amber-700 dark:text-amber-400">{x2(breakeven)} – {x2(target)}</strong> profitable, below target</span>}
          {target != null && <span><strong className="text-blue-700 dark:text-blue-300">{x2(target)} or more</strong> at target</span>}
          <span className="text-muted-foreground">Thresholds: Juan&apos;s unit-economics workbook</span>
        </div>
      )}
    </div>
  );
}

function Growth({ data, prev }: { data: AdvertisingDashboard; prev: AdvertisingDashboard | null }) {
  const b = data.blended;
  const ue = data.unitEconomics;
  const series = data.merSeries;
  // Whole-number MER axis, at least 0–4 so breakeven and target always show.
  const merTop = Math.max(4, Math.ceil(Math.max(0, ...series.map((p) => p.mer ?? 0))));
  const kpis = [
    { label: 'MER', value: x2(b.mer), delta: prev ? `prev. ${x2(prev.blended.mer)}` : '', tip: `Net sales ${aud(b.revenueAud)} ÷ spend ${aud(b.spendAud)}. Advertising tab.` },
    { label: 'New-customer revenue', value: aud(b.newCustomerRevenueAud), delta: b.revenueAud ? `${pct(b.newCustomerRevenueAud / b.revenueAud * 100)} of net sales` : '', tip: 'Revenue from first orders, Advertising tab.' },
    { label: 'New-customer orders', value: int.format(b.newCustomerOrders), delta: b.orders ? `${pct(b.newCustomerOrders / b.orders * 100)} of orders` : '', tip: 'First-purchase orders, Advertising tab.' },
    { label: 'Orders with no ad journey', value: int.format(b.noJourneyOrders), delta: b.orders ? `${pct(b.noJourneyOrders / b.orders * 100)} of orders` : '', tip: 'Store attribution cannot place them (no UTM journey).' },
  ];
  const rows = [
    ...data.channels.map((c) => ({ name: c.label, spend: c.spendAud, claimed: c.claimedAud, store: aud(c.storeLastAud), croas: c.spendAud ? c.claimedAud / c.spendAud : null, sroas: c.spendAud ? x2(c.storeLastAud / c.spendAud) : '—', tone: merTone(c.spendAud ? c.storeLastAud / c.spendAud : null, ue?.breakevenMer ?? null, ue?.targetMer ?? null) })),
    { name: 'Blended', spend: b.spendAud, claimed: b.claimedTotalAud, store: `${aud(b.revenueAud)} (all sales)`, croas: b.spendAud ? b.claimedTotalAud / b.spendAud : null, sroas: `MER ${x2(b.mer)}`, tone: merTone(b.mer, ue?.breakevenMer ?? null, ue?.targetMer ?? null) },
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="flex flex-col gap-1 rounded-lg border p-3" title={k.tip}>
            <span className="text-[13px] font-semibold text-muted-foreground">{k.label}</span>
            <span className="text-xl font-bold tabular-nums">{k.value}</span>
            <span className="text-[13px] font-semibold text-muted-foreground">{k.delta}</span>
          </div>
        ))}
      </div>
      <div>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-semibold" title="Net sales ÷ ad spend per Brisbane day, Advertising merSeries. Days without complete spend show no bar.">
            MER per day
            {series.some((p) => !p.spendComplete) && (
              <span className="ml-2 rounded bg-amber-50 px-2 py-0.5 text-[13px] font-medium text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                No bar on {series.filter((p) => !p.spendComplete).length} day(s): Google spend not loaded yet
              </span>
            )}
          </h3>
          {ue && (
            <div className="flex gap-4 text-[13px] text-muted-foreground">
              {ue.targetMer != null && <span><span className="mr-1 inline-block h-0.5 w-4 bg-orange-600 align-middle" />Target {x2(ue.targetMer)}</span>}
              <span><span className="mr-1 inline-block h-0.5 w-4 bg-red-700 align-middle" />Breakeven {x2(ue.breakevenMer)}</span>
            </div>
          )}
        </div>
        <AxisBars
          points={series.map((p) => ({ d: p.d, v: p.mer, tip: `${dayLabel(p.d)} · ${p.mer != null ? `MER ${x2(p.mer)}` : 'spend not complete'}` }))}
          top={merTop} step={1} unit="MER (net sales ÷ ad spend)" fmt={(v) => `${v.toFixed(1)}×`}
          barClass={(v) => (v != null && ue?.targetMer != null && v >= ue.targetMer ? 'bg-blue-700' : 'bg-blue-300 dark:bg-blue-800')}
          refs={[
            ...(ue ? [{ v: ue.breakevenMer, cls: 'bg-red-700' }] : []),
            ...(ue?.targetMer != null ? [{ v: ue.targetMer, cls: 'bg-orange-600' }] : []),
          ]}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.8fr_1fr]">
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-muted/50 text-[13px]">
              <tr>
                <th className="px-3 py-2 text-left font-bold">Channel</th>
                <th className="px-3 py-2 text-right font-bold">Spend</th>
                <th className="px-3 py-2 text-right font-bold" title="What the platform says it generated (Meta 7-day click / 1-day view; Google its own model).">Platform claims</th>
                <th className="px-3 py-2 text-right font-bold" title="Revenue of store orders whose last ad touch was this channel (UTM journey).">Store last-click</th>
                <th className="px-3 py-2 text-right font-bold" title="Platform claims ÷ spend">Claimed ROAS</th>
                <th className="px-3 py-2 text-right font-bold" title="Store last-click ÷ spend">Store ROAS</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className="border-t">
                  <td className="px-3 py-2 font-semibold">{r.name}</td>
                  <td className="px-3 py-2 text-right">{aud(r.spend)}</td>
                  <td className="px-3 py-2 text-right">{aud(r.claimed)}</td>
                  <td className="px-3 py-2 text-right">{r.store}</td>
                  <td className="px-3 py-2 text-right">{x2(r.croas)}</td>
                  <td className={cn('px-3 py-2 text-right font-bold', r.tone)}>{r.sroas}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t px-3 py-2 text-[13px] text-muted-foreground">
            Platforms together claim {x2(b.doubleCountRatio)}× the orders the store can attribute. Decide on MER; use the claims only to rank campaigns.
          </p>
        </div>
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
          <h3 className="text-[15px] font-bold text-amber-900 dark:text-amber-200">Replaces &ldquo;Shopify vs Meta Attribution&rdquo;</h3>
          <p className="text-sm leading-relaxed text-amber-950 dark:text-amber-100">
            That card added the US account&apos;s conversion value in USD as if it were AUD (Jul–Nov 2026 it showed Purchase ROAS 1.93 when the true value was 2.28).
            Everything here comes from the Advertising tab, converted and on the company revenue base.
          </p>
        </div>
      </div>
    </div>
  );
}

function Stock({ snap, risk, tpl, aimState }: {
  snap: StockValuationHistoryRecord;
  risk: { low: SKURow[]; critical: number; overCount: number; overValue: number } | null;
  tpl: { units: number; skus: number; pos: number } | null;
  aimState: { loading: boolean; error: string | null };
}) {
  const total = snap.totalInventory || 1;
  const share = (v: number) => pct(v / total * 100);
  const au = [
    { label: 'On production', v: snap.onProduction, cls: 'border-purple-300 bg-purple-50 dark:border-purple-900 dark:bg-purple-950/40', tip: 'Open production POs at China-W.', arrow: '→' },
    { label: 'China WH (net)', v: snap.china, cls: 'border-violet-300 bg-violet-50 dark:border-violet-900 dark:bg-violet-950/40', tip: 'China-W stock minus what is already on Container, DHL and 3PL Transit POs.', arrow: '→' },
    { label: 'Container (sea)', v: snap.container, cls: 'border-cyan-300 bg-cyan-50 dark:border-cyan-900 dark:bg-cyan-950/40', tip: 'Open POs with status CONTAINER.', arrow: '+' },
    { label: 'DHL (air)', v: snap.dhl, cls: 'border-orange-300 bg-orange-50 dark:border-orange-900 dark:bg-orange-950/40', tip: 'Open POs with status DHL-INBOUNDS.', arrow: '→' },
    { label: 'Main Warehouse', v: snap.mainWarehouse, cls: 'border-blue-300 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/40', tip: 'Stock in Australia, ready to ship.', arrow: '' },
  ];
  return (
    <div className="space-y-4">
      <h3 className="text-[15px] font-semibold">Where the money sits · Australia</h3>
      <div className="flex flex-wrap items-stretch gap-2">
        {au.map((n) => (
          <div key={n.label} className="flex min-w-[180px] flex-1 items-center gap-2">
            <div className={cn('flex flex-1 flex-col gap-1 rounded-lg border p-3', n.cls)} title={n.tip}>
              <span className="text-[13px] font-semibold">{n.label}</span>
              <span className="text-xl font-bold tabular-nums">{aud(n.v)}</span>
              <span className="text-[13px] text-muted-foreground">{share(n.v)} of stock</span>
            </div>
            {n.arrow && <span className="text-lg text-muted-foreground" aria-hidden="true">{n.arrow}</span>}
          </div>
        ))}
      </div>
      {snap.pesadoKorea > 0 && <p className="text-[13px] text-muted-foreground">Plus Pesado Korea {aud(snap.pesadoKorea)}.</p>}
      <h3 className="text-[15px] font-semibold">United States · planned apart</h3>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-[240px] flex-col gap-1 rounded-lg border border-lime-400 bg-lime-50 p-3 dark:border-lime-900 dark:bg-lime-950/40"
          title="Open POs with status 3PL-USA into 3PLUSA. Still inside China SOH until received; China above is net of them. Units, SKUs and POs: latest sync.">
          <span className="text-[13px] font-semibold">3PL Transit</span>
          <span className="text-xl font-bold tabular-nums">{aud(snap.usa3plTransit)}</span>
          <span className="text-[13px] text-muted-foreground">{tpl ? `${int.format(tpl.units)} u · ${tpl.skus} SKUs · ${tpl.pos} POs` : '…'}</span>
        </div>
        <span className="text-lg text-muted-foreground" aria-hidden="true">→</span>
        <div className="flex min-w-[240px] flex-col gap-1 rounded-lg border border-green-600 bg-green-50 p-3 dark:bg-green-950/40" title="Stock in the Unleashed warehouse 3PLUSA.">
          <span className="text-[13px] font-semibold">3PL USA</span>
          <span className="text-xl font-bold tabular-nums">{aud(snap.usa3pl)}</span>
          <span className="text-[13px] text-muted-foreground">{snap.usa3pl > 0 ? share(snap.usa3pl) + ' of stock' : 'Nothing received yet'}</span>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="overflow-x-auto rounded-lg border">
          <h3 className="border-b px-3 py-2.5 text-[15px] font-semibold"
            title="AIM 2026 KPI cache (latest sync): A-class SKUs with status CRITICAL (under 7 days of cover) or LOW STOCK (under 30). Discontinued SKUs, bundles built on demand and fees left out.">
            A-class SKUs running low in Australia{risk ? ` · ${risk.low.length} (${risk.critical} critical)` : ''}
          </h3>
          {risk ? (
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-[13px]">
                <tr>
                  <th className="px-3 py-2 text-left font-bold">SKU</th>
                  <th className="px-3 py-2 text-left font-bold">Product</th>
                  <th className="px-3 py-2 text-right font-bold" title="Days the Main Warehouse stock lasts at the current demand">Cover</th>
                  <th className="px-3 py-2 text-right font-bold" title="Container + DHL + On Production">On the way</th>
                  <th className="px-3 py-2 text-left font-bold">Verdict</th>
                </tr>
              </thead>
              <tbody>
                {risk.low.slice(0, 8).map((r) => (
                  <tr key={r.sku} className="border-t">
                    <td className="px-3 py-2 font-semibold">{r.sku}</td>
                    <td className="max-w-[280px] truncate px-3 py-2 text-muted-foreground" title={r.product}>{r.product}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.daysOfCover == null ? '—' : `${Math.round(r.daysOfCover)} d`}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{int.format(r.pipeline)}</td>
                    <td className="px-3 py-2">
                      <span className={cn('rounded-full px-2.5 py-0.5 text-[13px] font-bold', r.pipeline === 0 ? 'bg-red-700 text-white' : 'bg-orange-100 text-orange-900')}>
                        {r.pipeline === 0 ? 'Nothing coming' : 'Check ETA'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="px-3"><SectionState s={aimState} /></div>}
        </div>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1 rounded-lg border p-4" title="AIM 2026 status OVERSTOCK: more than 180 days of cover. Value = Main Warehouse units × Default Purchase Price, latest sync.">
            <span className="text-[13px] font-semibold text-muted-foreground">Overstock · over 180 days of cover</span>
            <span className="text-2xl font-bold tabular-nums">{risk ? aud(risk.overValue) : '…'}</span>
            <span className="text-[13px] text-muted-foreground">{risk ? `${risk.overCount} SKUs · ${snap.mainWarehouse ? pct(risk.overValue / snap.mainWarehouse * 100, 0) : '—'} of Main Warehouse value` : ''}</span>
          </div>
          <div className="flex flex-col gap-1 rounded-lg border p-4" title="AIM 2026 valuation: Container + DHL in transit to Australia.">
            <span className="text-[13px] font-semibold text-muted-foreground">Arriving in Australia</span>
            <span className="text-2xl font-bold tabular-nums">{aud(snap.container + snap.dhl)}</span>
            <span className="text-[13px] text-muted-foreground">Container {aud(snap.container)} · DHL {aud(snap.dhl)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
