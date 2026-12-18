-- 0070: automatic approval draws invoice numbers on the service-role client.
-- It has no auth.uid(), so is_member() alone refused it and every auto-approved
-- job was left on no draft. A signed-in non-member is still refused.
begin;
select plan(3);

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111','ops@example.com');
insert into public.tenants (id, name) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Laundry A'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Laundry B');
insert into public.memberships (user_id, tenant_id, role) values
  ('11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','super_admin');

set local role service_role;
set local "request.jwt.claim.role" = 'service_role';
select is(public.next_number('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','invoice','INV'),
          'INV00001', 'the service role can open a draft number for the tenant it names');
select is(public.next_number('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','invoice','INV'),
          'INV00002', 'and the sequence carries on without a gap');

reset role;
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = '11111111-1111-1111-1111-111111111111';
select throws_ok(
  $$select public.next_number('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','invoice','INV')$$,
  '42501', 'not a member of that tenant',
  'a signed-in member of one tenant still cannot draw numbers for another');

select * from finish();
rollback;
