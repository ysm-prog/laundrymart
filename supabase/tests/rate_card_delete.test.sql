-- Proof: deleting a rate card (0072). An unused card goes, with its prices; one a
-- customer is on, or that has priced a job, stays; and billing never moves.
begin;
select plan(16);
insert into auth.users (id, email) values
  ('22222222-2222-2222-2222-222222222222','office@example.com'),
  ('55555555-5555-5555-5555-555555555555','auditor@example.com');
insert into public.tenants (id, name) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Cards laundry');
insert into public.memberships (user_id, tenant_id, role) values
  ('22222222-2222-2222-2222-222222222222','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','operations_manager'),
  ('55555555-5555-5555-5555-555555555555','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','auditor');
insert into public.items (id, tenant_id, sku, item_code, name, category) values
  ('11110000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','TW','TW','Towels','bath_towel');
insert into public.rate_cards (id, tenant_id, name, updated_at) values
  ('e0000000-0000-0000-0000-000000000001','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Unused', '2026-01-01'),
  ('e0000000-0000-0000-0000-000000000002','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Used', '2026-01-01'),
  ('e0000000-0000-0000-0000-000000000003','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Lots', '2026-01-01'),
  ('e0000000-0000-0000-0000-000000000004','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Hidden', '2026-01-01');
insert into public.rate_card_prices (tenant_id, rate_card_id, item_id, unit_price)
select tenant_id, id, '11110000-0000-0000-0000-00000000000a', 0.30 from public.rate_cards;
insert into public.customers (id, tenant_id, customer_number, business_name, rate_card_id, archived_at) values
  ('c0000000-0000-0000-0000-000000000002','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','C2','Used Co','e0000000-0000-0000-0000-000000000002',null),
  ('c0000000-0000-0000-0000-000000000003','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','C3','Lot Co','e0000000-0000-0000-0000-000000000003',null),
  ('c0000000-0000-0000-0000-000000000004','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','C4','Hidden Co','e0000000-0000-0000-0000-000000000004',now());

set local role authenticated;
set local "request.jwt.claim.sub" = '55555555-5555-5555-5555-555555555555';
delete from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000001';
select is((select count(*)::int from public.rate_cards), 4, 'the auditor can delete nothing');

set local "request.jwt.claim.sub" = '22222222-2222-2222-2222-222222222222';
select throws_ok($$delete from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000002'$$, 'P0001',
  'Used cannot be deleted because 1 customer is on it. Move them to another rate card first, or deactivate this one.',
  'a card with a customer on it is refused, and says why');
select is((select count(*)::int from public.customers where rate_card_id = 'e0000000-0000-0000-0000-000000000002'), 1,
  'and the customer stays on it');
select is((select count(*)::int from public.customers where id = 'c0000000-0000-0000-0000-000000000004'), 0,
  'a hidden customer is invisible to the office');
select throws_like($$delete from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000004'$$,
  'Hidden cannot be deleted because 1 customer is on it%', 'and still holds their card');

insert into public.laundry_orders (id, tenant_id, customer_id, order_number) values
  ('d0000000-0000-0000-0000-000000000002','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-000000000002','LJ1');
select is((select first_used_at from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000002'), null,
  'a job that has not been priced does not mark the card');
insert into public.job_charge_snapshots (tenant_id, order_id, description, charge_type, quantity, unit_price, amount)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','d0000000-0000-0000-0000-000000000002','Towels','wash_only',10,0.30,3);
select isnt((select first_used_at from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000002'), null,
  'pricing a job for its customer does');
select is((select updated_at::date from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000002'), '2026-01-01'::date,
  'without moving Last changed');
update public.customers set rate_card_id = null where id = 'c0000000-0000-0000-0000-000000000002';
select throws_ok($$delete from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000002'$$, 'P0001',
  'Used cannot be deleted because it has been used to price jobs for invoicing. Deactivate it instead.',
  'so it cannot be deleted even once its customers have moved');

insert into public.laundry_orders (id, tenant_id, customer_id, order_number, booking_type, lot_count) values
  ('d0000000-0000-0000-0000-000000000003','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-000000000003','LJ2','lot',2);
select isnt((select first_used_at from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000003'), null,
  'a lot booking marks its card too');

select lives_ok($$delete from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000001'$$,
  'an unused card is deleted');
select is((select count(*)::int from public.rate_cards), 3, 'the delete landed');
select is((select count(*)::int from public.rate_card_prices where rate_card_id = 'e0000000-0000-0000-0000-000000000001'), 0,
  'and took its own prices with it');
select is((select amount from public.job_charge_snapshots), 3.00::numeric(12,2), 'no charge moved');

update public.rate_cards set name = 'Used rates' where id = 'e0000000-0000-0000-0000-000000000002';
select is((select updated_at::date from public.rate_cards where id = 'e0000000-0000-0000-0000-000000000002'), current_date,
  'a real edit still moves Last changed');

reset role;
select has_trigger('public', 'rate_cards', 'guard_rate_cards_delete', 'the guard is attached');
select * from finish();
rollback;
