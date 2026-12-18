-- 0069 · next_number: let the service role draw a number for the tenant it names
--
-- Automatic approval (lib/orders/auto-approve.ts) runs on the service-role
-- client, because the job is completed by whoever is at the counter and the
-- approval is the system's, not theirs. Placing that job on its customer's
-- draft calls next_number to open a draft when none is open. The guard below
-- tested only is_member(t), which reads auth.uid(); the service role has no
-- user, so every such call raised 42501 (PostgREST 403) and the job was left
-- approved but on no invoice. By 2026-12-18 that was 769 jobs.
--
-- The service role already bypasses RLS on every table and is only ever used
-- server-side with the tenant named by the caller (CLAUDE.md §2), so letting it
-- through here widens nothing it could not already write directly.
create or replace function public.next_number(t uuid, k text, p text default '')
returns text language plpgsql security definer set search_path = public as $$
declare n bigint; pre text;
begin
  -- Definer rights end at the tenant boundary: a signed-in caller may only draw
  -- numbers for a tenant they belong to. The service role names its tenant.
  if not (public.is_member(t) or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'not a member of that tenant' using errcode = '42501';
  end if;

  insert into public.number_sequences (tenant_id, kind, prefix)
    values (t, k, p) on conflict (tenant_id, kind) do nothing;
  update public.number_sequences
     set next_value = next_value + 1
   where tenant_id = t and kind = k
   returning next_value - 1, prefix into n, pre;
  return coalesce(nullif(pre, ''), p) || lpad(n::text, 5, '0');
end $$;
