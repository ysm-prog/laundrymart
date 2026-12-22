-- 0072_rate_card_delete — an unused rate card can be deleted; a used one cannot.
--
-- The client's request of 2026-12-22: remove cards made by mistake, refuse one that
-- is linked to customers or invoices, and leave billing history alone. 0068 already
-- lets the Owner and the Office manager delete a card, and its customers key is
-- `on delete set null` — so a delete would have moved every customer on the card to
-- Standard prices without a word.
--
-- **Which card priced a job was recorded nowhere.** A charge copies the price, not
-- the card, so a card whose customers had since moved looked unused. The first time
-- anything is priced for a customer on a card is now stamped on the card. Stamped on
-- the customer's card, not per price: a code the card left blank charges Standard,
-- and refusing to delete one card too many is the safe way to be wrong (it can still
-- be deactivated).
--
-- A trigger is the boundary, not the screen: `rate_cards` is on /rest/v1, and an
-- archived customer still on a card is invisible to every session.

alter table public.rate_cards add column if not exists first_used_at timestamptz;
comment on column public.rate_cards.first_used_at is
  'When a job was first priced for a customer on this card (0072). Set by trigger. '
  'A card that has one is part of the billing record and cannot be deleted.';

-- Being used is not an edit, so it must not move "Last changed".
drop trigger if exists set_rate_cards_updated_at on public.rate_cards;
create trigger set_rate_cards_updated_at
  before update of code, name, description, is_active, lot_price_ex_gst, updated_at on public.rate_cards
  for each row execute procedure public.set_updated_at();

-- Shared by the two tables a price is written to: a job's charges, and a lot
-- booking (which takes the card's lot price the moment it is booked).
create or replace function public.mark_rate_card_used()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.rate_cards rc
     set first_used_at = now()
    from public.laundry_orders o
    join public.customers c on c.id = o.customer_id and c.tenant_id = o.tenant_id
   where o.id = new.order_id and o.tenant_id = new.tenant_id
     and rc.id = c.rate_card_id and rc.tenant_id = c.tenant_id
     and rc.first_used_at is null;
  return null;
end $$;
revoke all on function public.mark_rate_card_used() from public, anon, authenticated;

drop trigger if exists mark_job_charge_rate_card_used on public.job_charge_snapshots;
create trigger mark_job_charge_rate_card_used after insert on public.job_charge_snapshots
  for each row execute function public.mark_rate_card_used();
drop trigger if exists mark_lot_price_rate_card_used on public.laundry_order_lot_prices;
create trigger mark_lot_price_rate_card_used after insert on public.laundry_order_lot_prices
  for each row execute function public.mark_rate_card_used();

create or replace function public.guard_rate_card_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare n int;
begin
  -- The laundry itself is going, and its cards with it.
  if not exists (select 1 from public.tenants where id = old.tenant_id) then return old; end if;

  select count(*) into n from public.customers
   where rate_card_id = old.id and tenant_id = old.tenant_id;
  if n > 0 then
    raise exception '% cannot be deleted because % on it. Move them to another rate card first, or deactivate this one.',
      old.name, case when n = 1 then '1 customer is' else n || ' customers are' end
      using errcode = 'P0001';
  end if;
  if old.first_used_at is not null then
    raise exception '% cannot be deleted because it has been used to price jobs for invoicing. Deactivate it instead.',
      old.name using errcode = 'P0001';
  end if;
  return old;
end $$;
revoke all on function public.guard_rate_card_delete() from public, anon, authenticated;

drop trigger if exists guard_rate_cards_delete on public.rate_cards;
create trigger guard_rate_cards_delete before delete on public.rate_cards
  for each row execute function public.guard_rate_card_delete();

-- ---------------------------------------------------------------- backfill --
-- Cards already used. A customer counts from when the audit log says they were put
-- on the card (from the card's creation where 0068 itself did it) until they were
-- taken off. The only statement here that changes a row.
with held as (
  select rc.id as card_id, rc.tenant_id, c.id as customer_id,
         coalesce((select min(a.created_at) from public.audit_logs a
                    where a.tenant_id = rc.tenant_id and a.entity = 'customer' and a.entity_id::text = c.id::text
                      and a.metadata -> 'rate_card' ->> 'to' = rc.id::text), rc.created_at) as since,
         case when c.rate_card_id = rc.id then 'infinity'::timestamptz
              else (select max(a.created_at) from public.audit_logs a
                     where a.tenant_id = rc.tenant_id and a.entity = 'customer' and a.entity_id::text = c.id::text
                       and a.metadata -> 'rate_card' ->> 'from' = rc.id::text) end as until
    from public.rate_cards rc
    join public.customers c on c.tenant_id = rc.tenant_id
   where c.rate_card_id = rc.id
      or exists (select 1 from public.audit_logs a
                  where a.tenant_id = rc.tenant_id and a.entity = 'customer' and a.entity_id::text = c.id::text
                    and rc.id::text in (a.metadata -> 'rate_card' ->> 'from', a.metadata -> 'rate_card' ->> 'to'))
), priced as (
  select order_id, created_at from public.job_charge_snapshots
  union all
  select order_id, created_at from public.laundry_order_lot_prices
), first_use as (
  select h.card_id, min(p.created_at) as at
    from held h
    join public.laundry_orders o on o.customer_id = h.customer_id and o.tenant_id = h.tenant_id
    join priced p on p.order_id = o.id and p.created_at >= h.since and p.created_at <= coalesce(h.until, 'infinity')
   group by h.card_id
)
update public.rate_cards rc set first_used_at = f.at
  from first_use f where f.card_id = rc.id and rc.first_used_at is null;

-- --------------------------------------------------------- self-assertions --
do $$
begin
  if has_function_privilege('authenticated', 'public.guard_rate_card_delete()', 'execute')
     or has_function_privilege('authenticated', 'public.mark_rate_card_used()', 'execute')
     or has_function_privilege('anon', 'public.guard_rate_card_delete()', 'execute') then
    raise exception '0072: no trigger function may be on the RPC surface';
  end if;
  if not (select prosecdef from pg_proc where oid = 'public.guard_rate_card_delete()'::regprocedure) then
    raise exception '0072: the delete guard must see customers the caller cannot';
  end if;
  if (select count(*) from pg_trigger where not tgisinternal and tgname in
       ('guard_rate_cards_delete', 'mark_job_charge_rate_card_used', 'mark_lot_price_rate_card_used',
        'set_rate_cards_updated_at')) <> 4 then
    raise exception '0072: a trigger is missing';
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'rate_cards') <> 4 then
    raise exception '0072: rate_cards must keep its four policies';
  end if;
end $$;
