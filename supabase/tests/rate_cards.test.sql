-- Proof: rate cards (0068). The Owner and the Office manager make a named price
-- list and assign it to customers; pricing roles read it; nobody else does; and
-- nothing about a card can reach across laundries.
begin;
select plan(26);

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111','counter@example.com'),
  ('22222222-2222-2222-2222-222222222222','owner@example.com'),
  ('33333333-3333-3333-3333-333333333333','office@example.com'),
  ('44444444-4444-4444-4444-444444444444','driver@example.com'),
  ('55555555-5555-5555-5555-555555555555','auditor@example.com'),
  ('66666666-6666-6666-6666-666666666666','other@example.com');

insert into public.tenants (id, name) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Cards laundry'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Another laundry');
insert into public.memberships (user_id, tenant_id, role) values
  ('11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','customer_service'),
  ('22222222-2222-2222-2222-222222222222','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','super_admin'),
  ('33333333-3333-3333-3333-333333333333','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','operations_manager'),
  ('44444444-4444-4444-4444-444444444444','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','driver'),
  ('55555555-5555-5555-5555-555555555555','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','auditor'),
  ('66666666-6666-6666-6666-666666666666','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','super_admin');

insert into public.customers (id, tenant_id, customer_number, business_name) values
  ('c0000000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','CUST00001','Glow Salon');

insert into public.items (id, tenant_id, sku, item_code, name, category, laundry_category) values
  ('11110000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   'TW-01','TW','Towels - Wash & Dry','bath_towel','towels'),
  ('11110000-0000-0000-0000-0000000000bb','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'TW-01','TW','Their towels','bath_towel','towels');

-- Another laundry's card, written before any session exists.
insert into public.rate_cards (id, tenant_id, name) values
  ('e0000000-0000-0000-0000-0000000000bb','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Their card');

set local role authenticated;

-- ------------------------------------------------- the owner makes a card --
set local "request.jwt.claim.sub" = '22222222-2222-2222-2222-222222222222';
select lives_ok(
  $$insert into public.rate_cards (id, tenant_id, name)
    values ('e0000000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Salon rates')$$,
  'the Owner can create a rate card');
select throws_ok(
  $$insert into public.rate_cards (tenant_id, name)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','  salon RATES ')$$,
  '23505', null, 'two cards with one name in a laundry are refused, ignoring case and spaces');
select lives_ok(
  $$insert into public.rate_card_prices (tenant_id, rate_card_id, item_id, unit_price)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','e0000000-0000-0000-0000-00000000000a',
            '11110000-0000-0000-0000-00000000000a', 0.30)$$,
  'and price one of the laundry''s item codes on it');
select throws_ok(
  $$insert into public.rate_card_prices (tenant_id, rate_card_id, item_id, unit_price)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','e0000000-0000-0000-0000-00000000000a',
            '11110000-0000-0000-0000-0000000000bb', 0.30)$$,
  '23503', 'that item is not in this laundry''s item list',
  'another laundry''s item cannot be priced on the card');
select throws_ok(
  $$insert into public.rate_card_prices (tenant_id, rate_card_id, item_id, unit_price)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','e0000000-0000-0000-0000-0000000000bb',
            '11110000-0000-0000-0000-00000000000a', 0.30)$$,
  '23503', null, 'and a price cannot be filed on another laundry''s card');

-- --------------------------------------------- the office manager assigns it --
set local "request.jwt.claim.sub" = '33333333-3333-3333-3333-333333333333';
update public.customers set rate_card_id = 'e0000000-0000-0000-0000-00000000000a'
 where id = 'c0000000-0000-0000-0000-00000000000a';
select is((select rate_card_id from public.customers where id = 'c0000000-0000-0000-0000-00000000000a'),
          'e0000000-0000-0000-0000-00000000000a'::uuid,
          'the Office manager can put a customer on the card (the write landed)');
select throws_ok(
  $$update public.customers set rate_card_id = 'e0000000-0000-0000-0000-0000000000bb'
     where id = 'c0000000-0000-0000-0000-00000000000a'$$,
  '23503', null, 'a customer cannot be put on another laundry''s card');
update public.rate_card_prices set unit_price = 0.28
 where rate_card_id = 'e0000000-0000-0000-0000-00000000000a';
select is((select unit_price from public.rate_card_prices
            where rate_card_id = 'e0000000-0000-0000-0000-00000000000a'), 0.28::numeric(12,2),
          'and can re-price the card');

-- ------------------------------------------- codes, lot price, deactivation --
select is((select code from public.rate_cards where id = 'e0000000-0000-0000-0000-00000000000a'),
          'RC00001', 'a card is given a code from the laundry''s own numbering');
insert into public.rate_cards (id, tenant_id, name)
values ('e0000000-0000-0000-0000-00000000000c','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Hotel rates');
select is((select code from public.rate_cards where id = 'e0000000-0000-0000-0000-00000000000c'),
          'RC00002', 'and the next card the next code');

update public.rate_cards set lot_price_ex_gst = 35 where id = 'e0000000-0000-0000-0000-00000000000a';
set local "request.jwt.claim.sub" = '11111111-1111-1111-1111-111111111111';
insert into public.laundry_orders (id, tenant_id, customer_id, order_number, booking_type, lot_count)
values ('d0000000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'c0000000-0000-0000-0000-00000000000a','LJ00001','lot',10);
set local "request.jwt.claim.sub" = '33333333-3333-3333-3333-333333333333';
select is((select unit_price_ex_gst || ':' || total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-00000000000a'), '35.00:385.00',
          'a lot booked for a customer on the card takes the card''s lot price: 10 x $35 + GST = $385');
update public.rate_cards set lot_price_ex_gst = 50 where id = 'e0000000-0000-0000-0000-00000000000a';
select is((select unit_price_ex_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-00000000000a'), 35.00::numeric(12,2),
          'and keeps it when the card''s lot price changes afterwards');

select throws_ok(
  $$update public.rate_card_prices set rental_price = -1
     where rate_card_id = 'e0000000-0000-0000-0000-00000000000a'$$,
  '23514', null, 'a negative rental price is refused');

update public.rate_cards set is_active = false where id = 'e0000000-0000-0000-0000-00000000000c';
select throws_ok(
  $$update public.customers set rate_card_id = 'e0000000-0000-0000-0000-00000000000c'
     where id = 'c0000000-0000-0000-0000-00000000000a'$$,
  '23514', 'that rate card is inactive, so it cannot be assigned to a customer',
  'an inactive card cannot be assigned');

update public.rate_cards set is_active = false where id = 'e0000000-0000-0000-0000-00000000000a';
update public.customers set business_name = 'Glow Salon Pty' where id = 'c0000000-0000-0000-0000-00000000000a';
select is((select rate_card_id || ':' || business_name from public.customers
            where id = 'c0000000-0000-0000-0000-00000000000a'),
          'e0000000-0000-0000-0000-00000000000a:Glow Salon Pty',
          'a customer on a card that is then deactivated stays on it, and can still be edited');

-- ------------------------------------------------------- everyone else --
set local "request.jwt.claim.sub" = '11111111-1111-1111-1111-111111111111';
select is((select count(*) from public.rate_cards)::int, 0, 'the counter reads no rate card');
select throws_ok(
  $$insert into public.rate_cards (tenant_id, name)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Counter rates')$$,
  '42501', null, 'and cannot make one');

set local "request.jwt.claim.sub" = '44444444-4444-4444-4444-444444444444';
select is((select count(*) from public.rate_card_prices)::int, 0, 'a driver reads no rate card price');

set local "request.jwt.claim.sub" = '55555555-5555-5555-5555-555555555555';
select is((select count(*) from public.rate_card_prices)::int, 1, 'the auditor reads the card''s prices');
update public.rate_card_prices set unit_price = 9
 where rate_card_id = 'e0000000-0000-0000-0000-00000000000a';
set local "request.jwt.claim.sub" = '22222222-2222-2222-2222-222222222222';
select is((select unit_price from public.rate_card_prices
            where rate_card_id = 'e0000000-0000-0000-0000-00000000000a'), 0.28::numeric(12,2),
          'and the auditor''s update changed nothing');

set local "request.jwt.claim.sub" = '66666666-6666-6666-6666-666666666666';
select is((select count(*) from public.rate_cards)::int, 1,
          'another laundry''s owner sees only their own card');

-- ----------------------------------------- deleting a card unassigns it --
set local "request.jwt.claim.sub" = '22222222-2222-2222-2222-222222222222';
delete from public.rate_cards where id = 'e0000000-0000-0000-0000-00000000000a';
select is((select rate_card_id from public.customers where id = 'c0000000-0000-0000-0000-00000000000a'),
          null::uuid, 'deleting a card puts its customers back on the usual prices');
select is((select tenant_id from public.customers where id = 'c0000000-0000-0000-0000-00000000000a'),
          'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
          'and leaves the customer in their laundry (set null names one column)');
reset role;
select is((select count(*) from public.rate_card_prices
            where tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')::int, 0,
          'and its prices go with it');

-- -------------------------------------------------------------- posture --
select ok(not has_table_privilege('authenticated', 'public.rate_card_prices', 'truncate'),
          'authenticated cannot truncate rate card prices');
select ok(not has_function_privilege('authenticated', 'public.guard_rate_card_price_item()', 'execute'),
          'the item guard is not on the RPC surface');

select * from finish();
rollback;
