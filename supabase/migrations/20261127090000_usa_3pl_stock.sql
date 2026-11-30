-- =============================================================================
-- US 3PL stock in AIM 2026 (27-Nov-2026)
-- =============================================================================
-- Mario, 27-Nov-2026: the dashboard did not see the US 3PL. Two new buckets:
--   3PLUSA      — stock in the Unleashed warehouse 3PLUSA (aim2026-sync-unleashed)
--   3PL Transit — open POs with CustomOrderStatus 3PL-USA into 3PLUSA
-- Goods on the way to the 3PL stay in China-W until the US receives them, the
-- same as Container, so China is valued net of 3PL Transit too.
-- Plan and decisions: docs/PLAN-3PL-USA-2026-11-27.md.
--
-- Additive only: no column is renamed or dropped. Past snapshots have no 3PL
-- rows, so their recalculated values do not change.

-- 1. The PO-lines table accepts the new stage. Without this the sync's upsert
--    throws and the whole purchase step fails.
alter table public.aim2026_inbound_po_lines
  drop constraint aim2026_inbound_po_lines_stage_check;
alter table public.aim2026_inbound_po_lines
  add constraint aim2026_inbound_po_lines_stage_check
  check (stage = any (array['On Production'::text, 'Container'::text, 'DHL'::text, '3PL Transit'::text]));

-- 2. Valuation history: one column per bucket, plus the recalculated pair.
alter table public.aim2026_stock_valuation_history
  add column if not exists usa_3pl numeric default 0,
  add column if not exists usa_3pl_transit numeric default 0,
  add column if not exists usa_3pl_recalc numeric,
  add column if not exists usa_3pl_transit_recalc numeric;

-- 3. The recalculation values both buckets and nets China of 3PL Transit.
--    Warehouse names are matched exactly: '3plusa' and '3pl transit' contain
--    none of the substrings the other buckets use.
create or replace function public.aim2026_recalc_valuation_history()
 returns table(snapshots integer, first_date date, last_date date)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_n int;
begin
  -- Stock is valued at the Default Purchase Price (what was paid in China).
  -- Freight, duty and insurance stay out of the stock value: they are reported
  -- as their own Xero expense categories, and adding them here counted the same
  -- money twice. They remain in COGS, margin, turnover and GMROI.
  with wh as (
    select s.snapshot_date, s.sku,
           sum(s.quantity) filter (where lower(s.warehouse) like '%main%')       main_q,
           sum(s.quantity) filter (where lower(s.warehouse) like '%china%')      china_q,
           sum(s.quantity) filter (where lower(s.warehouse) like '%container%')  cont_q,
           sum(s.quantity) filter (where lower(s.warehouse) like '%dhl%')        dhl_q,
           sum(s.quantity) filter (where lower(s.warehouse) like '%production%') prod_q,
           sum(s.quantity) filter (where lower(s.warehouse) like '%korea%')      korea_q,
           sum(s.quantity) filter (where lower(s.warehouse) = '3plusa')          usa_q,
           sum(s.quantity) filter (where lower(s.warehouse) = '3pl transit')     tpl_q
    from aim2026_soh_snapshots s
    group by 1, 2
  ),
  val as (
    select w.snapshot_date,
           sum(coalesce(w.main_q,0)  * coalesce(p.product_cost_china,0))         main_v,
           sum(greatest(0, coalesce(w.china_q,0) - coalesce(w.cont_q,0) - coalesce(w.dhl_q,0)
                           - coalesce(w.tpl_q,0))
               * coalesce(p.product_cost_china,0))                              china_v,
           sum(coalesce(w.cont_q,0)  * coalesce(p.product_cost_china,0))         cont_v,
           sum(coalesce(w.dhl_q,0)   * coalesce(p.product_cost_china,0))         dhl_v,
           sum(coalesce(w.prod_q,0)  * coalesce(p.product_cost_china,0))         prod_v,
           sum(coalesce(w.korea_q,0) * coalesce(p.product_cost_china,0))         korea_v,
           sum(coalesce(w.usa_q,0)   * coalesce(p.product_cost_china,0))         usa_v,
           sum(coalesce(w.tpl_q,0)   * coalesce(p.product_cost_china,0))         tpl_v,
           count(distinct w.sku) filter (where coalesce(p.product_cost_china,0) > 0) costed,
           count(distinct w.sku) filter (where coalesce(p.product_cost_china,0) = 0) missing
    from wh w
    left join aim2026_sku_parameters p on p.sku = w.sku
    group by 1
  )
  update aim2026_stock_valuation_history h
     set main_warehouse_recalc   = round(v.main_v),
         china_recalc            = round(v.china_v),
         container_recalc        = round(v.cont_v),
         dhl_recalc              = round(v.dhl_v),
         on_production_recalc    = round(v.prod_v),
         pesado_korea_recalc     = round(v.korea_v),
         usa_3pl_recalc          = round(v.usa_v),
         usa_3pl_transit_recalc  = round(v.tpl_v),
         total_inventory_recalc  = round(v.main_v + v.china_v + v.cont_v + v.dhl_v + v.prod_v + v.korea_v
                                         + v.usa_v + v.tpl_v),
         recalc_at               = now(),
         recalc_skus_costed      = v.costed,
         recalc_skus_missing_cost = v.missing
    from val v
   where v.snapshot_date = h.snapshot_date;

  get diagnostics v_n = row_count;

  return query
    select v_n,
           min(h.snapshot_date) filter (where h.recalc_at is not null),
           max(h.snapshot_date) filter (where h.recalc_at is not null)
    from aim2026_stock_valuation_history h;
end
$function$;

-- 4. Fill the new _recalc columns for every past snapshot (all 0: no 3PL rows yet).
select * from public.aim2026_recalc_valuation_history();
