-- 0068_rate_cards — named price lists, assigned to as many customers as they fit.
--
-- The client's specification of 2026-12-03 (docs/REQUIREMENTS-RATE-CARDS-AND-MULTI-JOB.md).
-- Until now a laundry had two places to put a price: the usual list (`laundry_prices`
-- with no customer) and one customer's own list (the same table, `customer_id` set).
-- With ~450 active customers that means either everybody pays the usual price or the
-- same salon rates are typed into forty customer pages.
--
-- A rate card is a named price list — "Salon rates", "Hotel rates" — priced by item
-- code, with an optional rental price per code and an optional lot price, assigned on
-- each customer's profile. A job is priced from
--
--   contract lines  →  the customer's rate card  →  Standard (the usual list)
--                   →  the item's own selling price
--
-- **Standard is the usual list, not a new row.** The 117 live usual prices stay in
-- `laundry_prices` (customer_id null) and are what a customer with no card pays;
-- the screens present them as the default "Standard" card. Moving them into
-- `rate_card_prices` would change every reader of the usual list for no change in
-- what anybody is charged.
--
-- **Customers' own prices are retired into cards** (decision 1). Two live customers
-- hold three `laundry_prices` rows with a customer; each gets a card of their own —
-- Standard copied, their rows laid over it — and is put on it. Their rows are deleted
-- only after the copy is asserted. Nothing about what they are charged changes.
--
-- **Card prices are a table of their own, not rows in `laundry_prices`**: every
-- reader of that table treats "no customer" as the usual list, and a card's rows
-- would have joined it.
--
-- **A deactivated card** cannot be newly assigned, and keeps pricing the customers
-- already on it until they are moved (decision 3). Deactivating replaces deleting.
--
-- **Its lot price** (when set) is what a lot booking for its customers is booked at;
-- 0067's trigger is rebuilt to read it. Bookings already taken keep their price.
--
-- Read through `can_read_pricing()`; written by the Owner and the Office manager —
-- the `pricing.write` holders. Every card carries a code (`RC00001`) from the same
-- per-laundry numbering as everything else.

-- ------------------------------------------------------- 1. the cards --
create table if not exists public.rate_cards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text not null,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text check (description is null or char_length(description) <= 500),
  is_active boolean not null default true,
  -- Excluding GST, like the laundry's own lot price (0067). Null = that setting.
  lot_price_ex_gst numeric(12,2) check (lot_price_ex_gst is null or (lot_price_ex_gst > 0 and lot_price_ex_gst <= 100000)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  -- The target of the composite foreign keys below: a price and a customer can
  -- only point at a card of their own laundry.
  constraint uq_rate_cards_id_tenant unique (id, tenant_id),
  constraint uq_rate_cards_code unique (tenant_id, code)
);

-- Two cards called "Salon" in one laundry is two answers to which one a customer
-- is on, so the name is unique, ignoring case and spaces.
create unique index if not exists uq_rate_cards_name
  on public.rate_cards (tenant_id, lower(btrim(name)));

comment on table public.rate_cards is
  'A named laundry price list (0068), priced by item code in rate_card_prices and '
  'assigned through customers.rate_card_id. A customer on none pays Standard, the '
  'usual list in laundry_prices.';

-- The code is the database's to give, from the laundry's own numbering, so two
-- cards made at once cannot share one. Same shape as next_number(), without its
-- membership check: the row being inserted already names its tenant, and RLS has
-- decided whether the caller may insert it.
create or replace function public.assign_rate_card_code()
returns trigger language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  if new.code is not null and btrim(new.code) <> '' then return new; end if;
  insert into public.number_sequences (tenant_id, kind, prefix)
    values (new.tenant_id, 'rate_card', 'RC') on conflict (tenant_id, kind) do nothing;
  update public.number_sequences set next_value = next_value + 1
   where tenant_id = new.tenant_id and kind = 'rate_card'
   returning next_value - 1 into n;
  new.code := 'RC' || lpad(n::text, 5, '0');
  return new;
end $$;
revoke all on function public.assign_rate_card_code() from public, anon, authenticated;

drop trigger if exists assign_rate_cards_code on public.rate_cards;
create trigger assign_rate_cards_code before insert on public.rate_cards
  for each row execute function public.assign_rate_card_code();

-- ------------------------------------------------------ 2. their prices --
create table if not exists public.rate_card_prices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  rate_card_id uuid not null,
  item_id uuid not null references public.items(id) on delete cascade,
  -- What the customer pays, GST included — the convention every list price in
  -- this app follows (0043). Zero is allowed for a card that prices only bags.
  unit_price numeric(12,2) not null default 0 check (unit_price >= 0),
  bag_price numeric(12,2) check (bag_price is null or bag_price >= 0),
  -- For a job row marked rental (0051), where it differs (decision 9). Null = the
  -- unit price applies to rental and own laundry alike.
  rental_price numeric(12,2) check (rental_price is null or rental_price >= 0),
  taxable boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint fk_rate_card_prices_card foreign key (rate_card_id, tenant_id)
    references public.rate_cards (id, tenant_id) on delete cascade,
  constraint uq_rate_card_prices_item unique (rate_card_id, item_id)
);

create index if not exists idx_rate_card_prices_item
  on public.rate_card_prices (tenant_id, item_id);

comment on table public.rate_card_prices is
  'One price per item code on a rate card (0068). GST-inclusive, like laundry_prices.';

-- ----------------------------------------------- 3. which card a customer is on --
alter table public.customers add column if not exists rate_card_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'fk_customers_rate_card') then
    -- `set null (rate_card_id)`: the key is composite, and plain set null would
    -- null `tenant_id` too. Cards are deactivated rather than deleted on screen,
    -- so this only ever fires on a laundry being removed.
    alter table public.customers
      add constraint fk_customers_rate_card foreign key (rate_card_id, tenant_id)
        references public.rate_cards (id, tenant_id) on delete set null (rate_card_id);
  end if;
end $$;

create index if not exists idx_customers_rate_card
  on public.customers (tenant_id, rate_card_id) where rate_card_id is not null;

comment on column public.customers.rate_card_id is
  'The rate card (0068) this customer is priced from. Null = Standard, the usual list.';

-- ------------------------------------------------------------- 4. guards --
-- A price only for an item of this laundry. A trigger, because `items` carries no
-- (id, tenant_id) key and adding one to the table the whole app resolves through
-- is a bigger change than this needs.
create or replace function public.guard_rate_card_price_item()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from public.items i
     where i.id = new.item_id and i.tenant_id = new.tenant_id and i.deleted_at is null
  ) then
    raise exception 'that item is not in this laundry''s item list' using errcode = '23503';
  end if;
  return new;
end $$;
revoke all on function public.guard_rate_card_price_item() from public, anon, authenticated;

drop trigger if exists guard_rate_card_prices_item on public.rate_card_prices;
create trigger guard_rate_card_prices_item
  before insert or update of item_id, tenant_id on public.rate_card_prices
  for each row execute function public.guard_rate_card_price_item();

-- A deactivated card cannot be newly assigned (decision 3). Named `price_card`, not
-- `rate_card`: 0017 already owns `guard_customer_rate_card()` and its trigger
-- `guard_customers_rate_card` (a contract must be the customer's own), and reusing
-- either name would silently replace that check. Only a *change* of card
-- is judged, so a customer already on a card that is later deactivated can still
-- be edited without being moved off it.
create or replace function public.guard_customer_price_card()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.rate_card_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.rate_card_id is not distinct from old.rate_card_id then return new; end if;
  if exists (select 1 from public.rate_cards rc
              where rc.id = new.rate_card_id and rc.tenant_id = new.tenant_id and not rc.is_active) then
    raise exception 'that rate card is inactive, so it cannot be assigned to a customer'
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.guard_customer_price_card() from public, anon, authenticated;

drop trigger if exists guard_customers_price_card on public.customers;
create trigger guard_customers_price_card
  before insert or update of rate_card_id on public.customers
  for each row execute function public.guard_customer_price_card();

drop trigger if exists set_rate_cards_updated_at on public.rate_cards;
create trigger set_rate_cards_updated_at before update on public.rate_cards
  for each row execute procedure public.set_updated_at();
drop trigger if exists set_rate_card_prices_updated_at on public.rate_card_prices;
create trigger set_rate_card_prices_updated_at before update on public.rate_card_prices
  for each row execute procedure public.set_updated_at();

-- ------------------------------------------------------------ 5. policies --
-- Four explicit policies per table, never a permissive `for all`: its USING half
-- grants SELECT too — the shape this schema has replaced seven times.
alter table public.rate_cards enable row level security;
alter table public.rate_card_prices enable row level security;

do $$
declare
  t text;
  writers text := '(select public.has_role(tenant_id, array[''super_admin'',''operations_manager'']))';
begin
  foreach t in array array['rate_cards', 'rate_card_prices'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated '
                   'using ((select public.can_read_pricing(tenant_id)))', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)',
                   t || '_insert', t, writers);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
                   t || '_update', t, writers, writers);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (%s)',
                   t || '_delete', t, writers);

    -- Supabase's default privileges grant every verb to anon and authenticated
    -- (0029), TRUNCATE among them, which RLS does not cover. Restated from nothing.
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- ------------------------------------------------- 6. lot price from the card --
-- 0067's trigger, rebuilt from its body (the latest definition). The one change:
-- the price of the day is the customer's card's lot price where it sets one, and
-- the laundry's own setting otherwise. A booking already taken keeps its price.
create or replace function public.sync_lot_booking_price()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_rate numeric;
  v_price numeric;
begin
  if new.booking_type is distinct from 'lot' then
    delete from public.laundry_order_lot_prices where order_id = new.id;
    return null;
  end if;

  select coalesce(t.gst_rate, 0.10) into v_rate from public.tenants t where t.id = new.tenant_id;

  select rc.lot_price_ex_gst into v_price
    from public.customers c
    join public.rate_cards rc on rc.id = c.rate_card_id and rc.tenant_id = c.tenant_id
   where c.id = new.customer_id and c.tenant_id = new.tenant_id;

  -- The unit price of the day the booking was taken, and never again: a row
  -- that already exists keeps its price however the standard one has moved.
  insert into public.laundry_order_lot_prices (order_id, tenant_id, unit_price_ex_gst, gst_rate)
  values (new.id, new.tenant_id,
          coalesce(v_price, public.standard_lot_price_ex_gst(new.tenant_id)), coalesce(v_rate, 0.10))
  on conflict (order_id) do nothing;

  update public.laundry_order_lot_prices p
     set total_ex_gst = round(new.lot_count * p.unit_price_ex_gst, 2),
         gst_amount = round(round(new.lot_count * p.unit_price_ex_gst, 2) * p.gst_rate, 2),
         total_inc_gst = round(new.lot_count * p.unit_price_ex_gst, 2)
                       + round(round(new.lot_count * p.unit_price_ex_gst, 2) * p.gst_rate, 2),
         updated_at = now()
   where p.order_id = new.id;
  return null;
end $$;
revoke all on function public.sync_lot_booking_price() from public, anon, authenticated;

-- ---------------------------------- 7. customers' own prices become their cards --
-- Decision 1. Each customer with own item prices gets "<name> rates": Standard
-- copied, their own rows laid over it, exactly as stored. A category-only own row
-- (no item) cannot be expressed on a card and is refused rather than dropped.
do $$
declare
  r record;
  v_card uuid;
  v_name text;
  v_own int;
  v_copied int;
begin
  if exists (select 1 from public.laundry_prices where customer_id is not null and item_id is null) then
    raise exception '0068: a customer price names no item code, so it cannot move onto a card';
  end if;

  for r in
    select c.id, c.tenant_id, c.business_name
      from public.customers c
     where exists (select 1 from public.laundry_prices lp where lp.customer_id = c.id)
  loop
    v_name := left(btrim(r.business_name), 74) || ' rates';
    if exists (select 1 from public.rate_cards
                where tenant_id = r.tenant_id and lower(btrim(name)) = lower(v_name)) then
      v_name := left(btrim(r.business_name), 64) || ' rates ' || left(r.id::text, 8);
    end if;

    insert into public.rate_cards (tenant_id, name, description)
    values (r.tenant_id, v_name, 'Carried over from this customer''s own prices when rate cards began.')
    returning id into v_card;

    insert into public.rate_card_prices (tenant_id, rate_card_id, item_id, unit_price, bag_price, taxable)
    select r.tenant_id, v_card, u.item_id, u.unit_price, u.bag_price, u.taxable
      from public.laundry_prices u
     where u.tenant_id = r.tenant_id and u.customer_id is null and u.item_id is not null;

    insert into public.rate_card_prices (tenant_id, rate_card_id, item_id, unit_price, bag_price, taxable)
    select r.tenant_id, v_card, o.item_id, o.unit_price, o.bag_price, o.taxable
      from public.laundry_prices o
     where o.customer_id = r.id and o.item_id is not null
    on conflict (rate_card_id, item_id) do update
      set unit_price = excluded.unit_price, bag_price = excluded.bag_price, taxable = excluded.taxable;

    -- Every own price is on the card, to the cent, before any of them goes.
    select count(*) into v_own from public.laundry_prices where customer_id = r.id;
    select count(*) into v_copied
      from public.laundry_prices o
      join public.rate_card_prices p on p.rate_card_id = v_card and p.item_id = o.item_id
     where o.customer_id = r.id
       and p.unit_price = o.unit_price and p.bag_price is not distinct from o.bag_price
       and p.taxable = o.taxable;
    if v_copied <> v_own then
      raise exception '0068: % of % own prices for % reached the card', v_copied, v_own, r.business_name;
    end if;

    update public.customers set rate_card_id = v_card where id = r.id;
    delete from public.laundry_prices where customer_id = r.id;
  end loop;
end $$;

-- ------------------------------------------------------- 8. self-assertions --
do $$
declare t text;
begin
  foreach t in array array['rate_cards', 'rate_card_prices'] loop
    if not (select relrowsecurity from pg_class where oid = format('public.%I', t)::regclass) then
      raise exception '0068: % must have row level security', t;
    end if;
    if (select count(*) from pg_policies where schemaname = 'public' and tablename = t) <> 4 then
      raise exception '0068: % carries exactly four policies', t;
    end if;
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and cmd = 'ALL') then
      raise exception '0068: no permissive for-all policy on %', t;
    end if;
    if (select qual from pg_policies where schemaname = 'public' and tablename = t
          and policyname = t || '_read') not ilike '%can_read_pricing%' then
      raise exception '0068: % must be read through can_read_pricing', t;
    end if;
    if has_table_privilege('anon', format('public.%I', t), 'select') then
      raise exception '0068: anon must hold no grant on %', t;
    end if;
    if has_table_privilege('authenticated', format('public.%I', t), 'truncate') then
      raise exception '0068: authenticated must not truncate %', t;
    end if;
  end loop;

  if has_function_privilege('authenticated', 'public.guard_rate_card_price_item()', 'execute')
     or has_function_privilege('authenticated', 'public.guard_customer_price_card()', 'execute')
     or has_function_privilege('authenticated', 'public.assign_rate_card_code()', 'execute')
     or has_function_privilege('authenticated', 'public.sync_lot_booking_price()', 'execute') then
    raise exception '0068: no trigger function may be on the RPC surface';
  end if;
  if (select count(*) from pg_constraint
       where conrelid = 'public.customers'::regclass and contype = 'f'
         and confrelid = 'public.rate_cards'::regclass) <> 1 then
    -- A second key would make a `rate_cards(...)` embed from customers
    -- ambiguous (PGRST201) — the trap 0038 and 0047 record.
    raise exception '0068: customers must carry exactly one foreign key to rate_cards';
  end if;
  if exists (select 1 from public.laundry_prices where customer_id is not null) then
    raise exception '0068: every customer''s own price must have moved onto a card';
  end if;
  if (select prosrc from pg_proc where oid = 'public.guard_customer_rate_card()'::regprocedure)
       not like '%rate_card_agreement_id%'
     or not exists (select 1 from pg_trigger where tgname = 'guard_customers_rate_card'
                     and tgrelid = 'public.customers'::regclass) then
    raise exception '0068: 0017''s contract guard on customers must be left exactly as it was';
  end if;
  if (select prosrc from pg_proc where oid = 'public.sync_lot_booking_price()'::regprocedure)
       not like '%standard_lot_price_ex_gst(new.tenant_id)%' then
    raise exception '0068: the lot trigger must still fall back to the laundry''s own lot price';
  end if;
  if not (select prosecdef from pg_proc where oid = 'public.sync_lot_booking_price()'::regprocedure) then
    raise exception '0068: the lot price trigger must stay SECURITY DEFINER';
  end if;
end $$;
