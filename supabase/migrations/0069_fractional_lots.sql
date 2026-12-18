-- 0069_fractional_lots — a lot booking may be part of a lot.
--
-- The client's request of 2026-12-18: "How many lots?" took whole numbers only
-- (0066's `integer`, 1 to 9,999). They book half lots — 0.5, 1.5, 2.5 — and the
-- price is proportional: 0.5 lots at $40.00 is $20.00 excl. GST, $22.00 incl.
--
-- What changes:
--
--   * `laundry_orders.lot_count` becomes `numeric` — **unconstrained**, not
--     `numeric(8,2)`. A typmod would silently round 0.555 to 0.56, and the ask
--     was "without rounding or truncation": a count the database cannot hold
--     exactly must be refused, not quietly changed. So the scale is a check
--     constraint instead (`lot_count = trunc(lot_count, 2)`), and the app's
--     `readLotCount` refuses a third decimal with a sentence before it gets here.
--     Unconstrained also means a whole count reads back as `10`, not `10.00`.
--   * The booking check allows more than zero rather than at least one:
--     `0 < lot_count <= 9999`, at most two decimal places.
--
-- What does not:
--
--   * **The price.** `sync_lot_booking_price` (0068's body) already computes
--     `round(lot_count × unit, 2)` in numeric, so 0.5 × $40.00 = $20.00 and the
--     GST and inclusive total follow with no change to the function. It is not
--     re-created here — re-creating it from an older ancestor is the trap this
--     schema has recorded three times. The rate card's lot price and the
--     laundry's lot price setting both still decide the unit price.
--   * **Every existing row.** An integer converts to numeric exactly; on the
--     live project 889 jobs, 596 of them lot bookings of 1 to 103 lots, read the
--     same, and their stored prices are not recomputed (the trigger is not
--     attached while the column is rewritten, and a rewrite fires no trigger).
--   * The invoice and charge tables already hold `numeric(12,2)` quantities, so
--     a 1.5-lot charge and its invoice line need nothing.
--
-- One mechanical step worth knowing: the price trigger fires on
-- `update of booking_type, lot_count`, and Postgres refuses to change the type
-- of a column a trigger's column list names. So the trigger is dropped, the
-- column altered, and the trigger re-created exactly as 0066 defined it — the
-- function it calls is untouched.
--
-- Adds no table, policy, function or capability; changes no stored value.

drop trigger if exists sync_laundry_orders_lot_price on public.laundry_orders;

alter table public.laundry_orders
  drop constraint if exists chk_laundry_orders_booking_type;

alter table public.laundry_orders
  alter column lot_count type numeric using lot_count::numeric;

alter table public.laundry_orders
  add constraint chk_laundry_orders_booking_type check (
    (booking_type = 'standard' and lot_count is null and lot_notes is null)
    or (booking_type = 'lot' and lot_count is not null
        and lot_count > 0 and lot_count <= 9999
        and lot_count = trunc(lot_count, 2))
  );

comment on column public.laundry_orders.lot_count is
  'How many lots a lot booking is for — more than 0, at most 9,999, up to two '
  'decimal places, so half lots (0.5, 1.5) are bookable (0066, widened by 0069).';

create trigger sync_laundry_orders_lot_price
  after insert or update of booking_type, lot_count on public.laundry_orders
  for each row execute function public.sync_lot_booking_price();

-- --------------------------------------------------- self-assertions --
do $$
declare
  v_type text;
begin
  select format_type(a.atttypid, a.atttypmod) into v_type
    from pg_attribute a
   where a.attrelid = 'public.laundry_orders'::regclass and a.attname = 'lot_count' and not a.attisdropped;
  if v_type is distinct from 'numeric' then
    raise exception '0069: lot_count must be unconstrained numeric, found %', v_type;
  end if;

  if (select count(*) from pg_trigger
       where tgrelid = 'public.laundry_orders'::regclass
         and tgname = 'sync_laundry_orders_lot_price' and not tgisinternal) <> 1 then
    raise exception '0069: the lot price trigger must be attached again, exactly once';
  end if;
  if (select tgfoid from pg_trigger
       where tgrelid = 'public.laundry_orders'::regclass
         and tgname = 'sync_laundry_orders_lot_price') <> 'public.sync_lot_booking_price()'::regprocedure then
    raise exception '0069: the lot price trigger must call sync_lot_booking_price';
  end if;

  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'public.laundry_orders'::regclass
         and conname = 'chk_laundry_orders_booking_type') not ilike '%trunc%' then
    raise exception '0069: the booking check must refuse a third decimal place';
  end if;

  if has_function_privilege('authenticated', 'public.sync_lot_booking_price()', 'execute') then
    raise exception '0069: the lot price trigger function must stay off the RPC surface';
  end if;
end $$;
