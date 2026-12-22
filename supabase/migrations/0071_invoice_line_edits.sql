-- 0071 · Edit a draft invoice's lines, and keep the edit
--
-- A draft's job lines are re-derived from the frozen job charges every time a job
-- joins or leaves it (`rebuildJobLines`), so a quantity or price typed onto one
-- would silently revert with the next approval. Three things make an edit last:
--
--   1. `invoice_lines.generated_quantity/_unit_price/_amount` hold what the line
--      was written with, on a line somebody has since adjusted. Null on every
--      other line. They are what a rebuild matches an adjustment back by, and what
--      the screen shows as "was".
--   2. `save_invoice_line_edits()` applies a whole set of edits and re-totals the
--      invoice in one transaction, refusing all of it if any line has moved since
--      the page was read.
--   3. `replace_job_invoice_lines()` swaps the job lines in one transaction, and
--      only while the adjustments the caller carried forward are still the ones
--      on the invoice. Two rebuilds racing used to be harmless; with adjustments
--      the second would have read none and dropped them.
--
-- The frozen job charges, the price lists, the rate cards and every other invoice
-- are not touched. Both functions are SECURITY INVOKER, so RLS and
-- `guard_invoice_line_draft_only` decide who may write and to what.
-- Adds no table and no policy, and changes no row.

alter table public.invoice_lines
  add column if not exists generated_quantity numeric(12,2),
  add column if not exists generated_unit_price numeric(12,2),
  add column if not exists generated_amount numeric(12,2);

do $$ begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.invoice_lines'::regclass
                   and conname = 'chk_invoice_lines_generated') then
    alter table public.invoice_lines add constraint chk_invoice_lines_generated
      check (num_nonnulls(generated_quantity, generated_unit_price, generated_amount) in (0, 3));
  end if;
end $$;

comment on column public.invoice_lines.generated_quantity is
  'What this line was written with before somebody adjusted it on the invoice; null if nobody has.';

create or replace function public.save_invoice_line_edits(p_invoice uuid, p_edits jsonb)
returns integer language plpgsql security invoker set search_path = public as $$
declare
  v_status text;
  v_edit record;
  v_line public.invoice_lines%rowtype;
  v_count integer := 0;
begin
  -- Locked, so a job joining this draft waits rather than rebuilding under the edit.
  select status into v_status from public.invoices where id = p_invoice for update;
  if v_status is null then
    raise exception 'That invoice could not be found.';
  end if;
  if v_status <> 'draft' then
    raise exception 'This invoice is no longer a draft, so its lines cannot change.';
  end if;

  for v_edit in
    select * from jsonb_to_recordset(p_edits) as e(
      id uuid, quantity numeric, unit_price numeric, amount numeric,
      was_quantity numeric, was_unit_price numeric, was_amount numeric,
      description text)
  loop
    if v_edit.quantity is null or v_edit.unit_price is null or v_edit.amount is null
       or v_edit.quantity < 0 or v_edit.unit_price < 0 or v_edit.amount < 0 then
      raise exception 'Every line needs a quantity, a unit price and an amount of zero or more.';
    end if;

    select * into v_line from public.invoice_lines
     where id = v_edit.id and invoice_id = p_invoice
       and quantity = v_edit.was_quantity
       and unit_price = v_edit.was_unit_price
       and amount = v_edit.was_amount;
    if not found then
      raise exception 'This invoice changed while you were editing it, so nothing was saved. Check the lines and make your change again.';
    end if;

    if v_line.origin <> 'manual' and v_line.generated_quantity is null then
      v_line.generated_quantity := v_line.quantity;
      v_line.generated_unit_price := v_line.unit_price;
      v_line.generated_amount := v_line.amount;
    end if;
    -- Typed back to what it was: no longer an adjustment.
    if v_line.generated_quantity = round(v_edit.quantity, 2)
       and v_line.generated_unit_price = round(v_edit.unit_price, 2)
       and v_line.generated_amount = round(v_edit.amount, 2) then
      v_line.generated_quantity := null;
      v_line.generated_unit_price := null;
      v_line.generated_amount := null;
    end if;

    update public.invoice_lines
       set quantity = v_edit.quantity, unit_price = v_edit.unit_price, amount = v_edit.amount,
           -- Sent only for a job line whose own words state the count that changed.
           description = coalesce(nullif(btrim(v_edit.description), ''), description),
           generated_quantity = v_line.generated_quantity,
           generated_unit_price = v_line.generated_unit_price,
           generated_amount = v_line.generated_amount
     where id = v_line.id;
    -- RLS refuses an UPDATE by matching nothing and saying nothing.
    if not found then
      raise exception 'Your role cannot change the lines on an invoice.';
    end if;
    v_count := v_count + 1;
  end loop;

  perform public.recalculate_invoice(p_invoice);
  return v_count;
end $$;

-- False means the adjustments on the invoice are not the ones the caller read,
-- so nothing was written and it should read again.
create or replace function public.replace_job_invoice_lines(
  p_invoice uuid, p_lines jsonb, p_seen jsonb, p_actor uuid default null)
returns boolean language plpgsql security invoker set search_path = public as $$
declare
  v_tenant uuid;
  v_status text;
begin
  select tenant_id, status into v_tenant, v_status
    from public.invoices where id = p_invoice for update;
  if v_tenant is null then
    raise exception 'That invoice could not be found.';
  end if;
  if v_status <> 'draft' then
    raise exception 'This invoice is no longer a draft, so its lines cannot change.';
  end if;

  if exists (
    (select id, quantity, unit_price, amount from public.invoice_lines
      where invoice_id = p_invoice and origin = 'job' and generated_quantity is not null
     except
     select id, quantity, unit_price, amount from jsonb_to_recordset(p_seen)
       as s(id uuid, quantity numeric, unit_price numeric, amount numeric))
    union all
    (select id, quantity, unit_price, amount from jsonb_to_recordset(p_seen)
       as s(id uuid, quantity numeric, unit_price numeric, amount numeric)
     except
     select id, quantity, unit_price, amount from public.invoice_lines
      where invoice_id = p_invoice and origin = 'job' and generated_quantity is not null)
  ) then
    return false;
  end if;

  delete from public.invoice_lines where invoice_id = p_invoice and origin = 'job';

  insert into public.invoice_lines (
    tenant_id, created_by, invoice_id, laundry_order_id, item_id, gl_account_id, agreement_id,
    description, charge_type, quantity, unit_price, amount, taxable, origin, sequence,
    generated_quantity, generated_unit_price, generated_amount)
  select v_tenant, coalesce(auth.uid(), p_actor), p_invoice, l.laundry_order_id, l.item_id,
         l.gl_account_id, l.agreement_id, l.description, l.charge_type, l.quantity,
         l.unit_price, l.amount, l.taxable, 'job', l.sequence,
         l.generated_quantity, l.generated_unit_price, l.generated_amount
    from jsonb_to_recordset(p_lines) as l(
      laundry_order_id uuid, item_id uuid, gl_account_id uuid, agreement_id uuid,
      description text, charge_type text, quantity numeric, unit_price numeric, amount numeric,
      taxable boolean, sequence integer,
      generated_quantity numeric, generated_unit_price numeric, generated_amount numeric);
  return true;
end $$;

revoke all on function public.save_invoice_line_edits(uuid, jsonb) from public, anon;
revoke all on function public.replace_job_invoice_lines(uuid, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.save_invoice_line_edits(uuid, jsonb) to authenticated, service_role;
grant execute on function public.replace_job_invoice_lines(uuid, jsonb, jsonb, uuid) to authenticated, service_role;

do $$
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'invoice_lines'
         and column_name in ('generated_quantity','generated_unit_price','generated_amount')) <> 3 then
    raise exception '0071: invoice_lines is missing a generated column';
  end if;
  if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace
              and proname in ('save_invoice_line_edits','replace_job_invoice_lines') and prosecdef) then
    raise exception '0071: the line writers must stay SECURITY INVOKER, or RLS stops deciding';
  end if;
  if has_function_privilege('anon', 'public.save_invoice_line_edits(uuid,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.replace_job_invoice_lines(uuid,jsonb,jsonb,uuid)', 'execute') then
    raise exception '0071: anon can reach a line writer';
  end if;
  if not has_function_privilege('authenticated', 'public.save_invoice_line_edits(uuid,jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.replace_job_invoice_lines(uuid,jsonb,jsonb,uuid)', 'execute') then
    raise exception '0071: a line writer is not callable by the app';
  end if;
end $$;
