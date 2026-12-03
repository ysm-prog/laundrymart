-- 0068_rate_cards — a named price list, assigned to as many customers as it fits.
--
-- The owner's request (2026-12-03): "add rate cards, and assign one to each
-- customer". Until now a laundry had two places to put a price: the usual list
-- (`laundry_prices` with no customer) and one customer's own list (the same
-- table, `customer_id` set). With 451 active customers that means either
-- everybody pays the usual price or somebody types the same salon rates into
-- forty customer pages, and re-types them forty times when they change.
--
-- A rate card is the missing middle: "Salon rates", "Hotel rates", priced once
-- by item code, and assigned on each customer's Billing & pricing card. The
-- pricing order becomes
--
--   contract lines  →  the customer's own price  →  their rate card
--                   →  the usual price  →  the item's own selling price
--
-- The customer's own price stays above the card, so every override already
-- typed keeps winning and nothing already priced moves.
--
-- **Its prices are a table of their own, not rows in `laundry_prices`.** Every
-- existing reader of that table treats `customer_id is null` as the usual list
-- (the usual-price screen, "Fill from my item prices", the pricer's fallback,
-- the pickers' live rate). A rate card row would also have no customer, and
-- would silently join the usual list on all of them. A separate table cannot.
--
-- **Not the agreement-based "rate card" of 0017.** That is
-- `customers.rate_card_agreement_id`, a version of a service contract belonging
-- to one customer, and it stays exactly as it is (the screens now call it
-- "Contract rates"). The live laundry holds no contracts.
--
-- Read through `can_read_pricing()` like every other price (0033); written by
-- the Owner and the Office manager — the `pricing.write` holders, and the two
-- roles 0025 lets write the rest of the job→invoice flow.
--
-- Adds two tables, one column on `customers`, one guard; drops nothing and
-- changes no existing row. Every customer reads "no rate card".

-- ------------------------------------------------------- 1. the cards --
create table if not exists public.rate_cards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  notes text check (notes is null or char_length(notes) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  -- The target of the two composite foreign keys below: a price and a
  -- customer can only point at a card of their own laundry.
  constraint uq_rate_cards_id_tenant unique (id, tenant_id)
);

-- Two cards called "Salon" in one laundry is two answers to which one a
-- customer is on, so the name is unique, ignoring case and spaces.
create unique index if not exists uq_rate_cards_name
  on public.rate_cards (tenant_id, lower(btrim(name)));

comment on table public.rate_cards is
  'A named laundry price list (0068), priced by item code in rate_card_prices and '
  'assigned to customers through customers.rate_card_id. Sits between a customer''s '
  'own laundry_prices row and the usual list.';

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
  taxable boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  -- Deleting a card takes its prices with it; a card can never be priced by
  -- another laundry's rows.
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
    -- `set null (rate_card_id)` and not plain `set null`: the key is composite,
    -- and plain set null would null `tenant_id` too.
    alter table public.customers
      add constraint fk_customers_rate_card foreign key (rate_card_id, tenant_id)
        references public.rate_cards (id, tenant_id) on delete set null (rate_card_id);
  end if;
end $$;

create index if not exists idx_customers_rate_card
  on public.customers (tenant_id, rate_card_id) where rate_card_id is not null;

comment on column public.customers.rate_card_id is
  'The rate card (0068) this customer is priced from, beneath their own laundry '
  'prices and above the usual list. Null = the usual list.';

-- ------------------------------------------- 4. an item from this laundry --
-- A trigger, not a foreign key, because `items` carries no (id, tenant_id) key
-- and adding one to the table the whole app resolves through is a bigger change
-- than this needs. Raises out loud where a policy would write zero rows.
create or replace function public.guard_rate_card_price_item()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from public.items i
     where i.id = new.item_id and i.tenant_id = new.tenant_id and i.deleted_at is null
  ) then
    raise exception 'that item is not in this laundry''s item list'
      using errcode = '23503';
  end if;
  return new;
end $$;
revoke all on function public.guard_rate_card_price_item() from public, anon, authenticated;

drop trigger if exists guard_rate_card_prices_item on public.rate_card_prices;
create trigger guard_rate_card_prices_item
  before insert or update of item_id, tenant_id on public.rate_card_prices
  for each row execute function public.guard_rate_card_price_item();

drop trigger if exists set_rate_cards_updated_at on public.rate_cards;
create trigger set_rate_cards_updated_at before update on public.rate_cards
  for each row execute procedure public.set_updated_at();
drop trigger if exists set_rate_card_prices_updated_at on public.rate_card_prices;
create trigger set_rate_card_prices_updated_at before update on public.rate_card_prices
  for each row execute procedure public.set_updated_at();

-- ------------------------------------------------------------ 5. policies --
-- Four explicit policies per table, never a permissive `for all`: its USING
-- half grants SELECT too — the shape this schema has replaced seven times.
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

-- ------------------------------------------------------- 6. self-assertions --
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

  if has_function_privilege('authenticated', 'public.guard_rate_card_price_item()', 'execute') then
    raise exception '0068: the guard must not be on the RPC surface';
  end if;
  if (select count(*) from pg_constraint
       where conrelid = 'public.customers'::regclass and contype = 'f'
         and confrelid = 'public.rate_cards'::regclass) <> 1 then
    -- A second key would make a `rate_cards(...)` embed from customers
    -- ambiguous (PGRST201) — the trap 0038 and 0047 record.
    raise exception '0068: customers must carry exactly one foreign key to rate_cards';
  end if;
  if exists (select 1 from public.customers where rate_card_id is not null) then
    raise exception '0068: no customer may arrive already on a rate card';
  end if;
end $$;
