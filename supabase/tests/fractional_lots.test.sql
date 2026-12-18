-- Proof: a lot booking may be part of a lot (0069), and the price follows it.
--
-- The client's table, checked here against the trigger rather than by reading
-- it: 0.5 lots is $20.00 + $2.00 GST = $22.00, 1.5 is $66.00, 2.5 is $110.00,
-- 3.5 is $154.00 — at the standard $40.00. A customer on a rate card with its
-- own lot price is charged that, proportionally. A third decimal place is
-- refused rather than rounded, and a whole number still books as it always did.
begin;
select plan(17);

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111','counter@example.com'),
  ('22222222-2222-2222-2222-222222222222','owner@example.com');

insert into public.tenants (id, name) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Half lots laundry');
insert into public.memberships (user_id, tenant_id, role) values
  ('11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','customer_service'),
  ('22222222-2222-2222-2222-222222222222','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','super_admin');

-- A card with its own lot price, written before any session exists.
insert into public.rate_cards (id, tenant_id, name, lot_price_ex_gst) values
  ('e0000000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Salon rates', 35);

insert into public.customers (id, tenant_id, customer_number, business_name, rate_card_id) values
  ('c0000000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','CUST00001','ABC Hotel', null),
  ('c0000000-0000-0000-0000-00000000000b','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','CUST00002','Glow Salon',
   'e0000000-0000-0000-0000-00000000000a');

set local role authenticated;
set local "request.jwt.claim.sub" = '11111111-1111-1111-1111-111111111111';

-- The counter books the client's four fractional counts and one whole one.
insert into public.laundry_orders (id, tenant_id, customer_id, order_number, booking_type, lot_count) values
  ('d0000000-0000-0000-0000-000000000005','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00001','lot',0.5),
  ('d0000000-0000-0000-0000-000000000015','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00002','lot',1.5),
  ('d0000000-0000-0000-0000-000000000025','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00003','lot',2.5),
  ('d0000000-0000-0000-0000-000000000035','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00004','lot',3.5),
  ('d0000000-0000-0000-0000-000000000020','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00005','lot',2),
  ('d0000000-0000-0000-0000-0000000000b1','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000b','LJ00006','lot',1.5);

select is((select lot_count::text from public.laundry_orders
            where id = 'd0000000-0000-0000-0000-000000000005'), '0.5',
          'half a lot is stored as typed, not rounded to a whole lot');
select is((select lot_count::text from public.laundry_orders
            where id = 'd0000000-0000-0000-0000-000000000020'), '2',
          'a whole count still reads back as a whole number');

select throws_ok(
  $$insert into public.laundry_orders (tenant_id, customer_id, order_number, booking_type, lot_count)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00099','lot',0.555)$$,
  '23514', null, 'a third decimal place is refused rather than rounded');
select throws_ok(
  $$insert into public.laundry_orders (tenant_id, customer_id, order_number, booking_type, lot_count)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00099','lot',0)$$,
  '23514', null, 'zero lots is still refused');
select throws_ok(
  $$insert into public.laundry_orders (tenant_id, customer_id, order_number, booking_type, lot_count)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00099','lot',-0.5)$$,
  '23514', null, 'a negative count is refused');
select throws_ok(
  $$insert into public.laundry_orders (tenant_id, customer_id, order_number, booking_type, lot_count)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00099','lot',9999.5)$$,
  '23514', null, 'more than 9,999 lots is refused');
select lives_ok(
  $$insert into public.laundry_orders (tenant_id, customer_id, order_number, booking_type, lot_count)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','c0000000-0000-0000-0000-00000000000a','LJ00098','lot',0.25)$$,
  'a quarter lot (two decimal places) is accepted');

-- ------------------------------------------------- the owner reads the money --
set local "request.jwt.claim.sub" = '22222222-2222-2222-2222-222222222222';

select is((select total_ex_gst || '/' || gst_amount || '/' || total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000005'), '20.00/2.00/22.00',
          '0.5 lots: $20.00 + $2.00 GST = $22.00');
select is((select total_ex_gst || '/' || gst_amount || '/' || total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000015'), '60.00/6.00/66.00',
          '1.5 lots: $60.00 + $6.00 GST = $66.00');
select is((select total_ex_gst || '/' || gst_amount || '/' || total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000025'), '100.00/10.00/110.00',
          '2.5 lots: $100.00 + $10.00 GST = $110.00');
select is((select total_ex_gst || '/' || gst_amount || '/' || total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000035'), '140.00/14.00/154.00',
          '3.5 lots: $140.00 + $14.00 GST = $154.00');
select is((select total_ex_gst || '/' || gst_amount || '/' || total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000020'), '80.00/8.00/88.00',
          '2 lots: $80.00 + $8.00 GST = $88.00, exactly as before');
select is((select unit_price_ex_gst || ':' || total_ex_gst || '/' || gst_amount || '/' || total_inc_gst
             from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-0000000000b1'), '35.00:52.50/5.25/57.75',
          'a customer on a rate card pays the card''s lot price, proportionally: 1.5 x $35 = $52.50 + $5.25');

-- ------------------------------------------------------- editing the count --
update public.laundry_orders set lot_count = 1 where id = 'd0000000-0000-0000-0000-000000000015';
select is((select total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000015'), 44.00::numeric(12,2),
          'editing 1.5 lots down to 1 recomputes the total to $44.00');
update public.laundry_orders set lot_count = 0.5 where id = 'd0000000-0000-0000-0000-000000000020';
select is((select total_inc_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000020'), 22.00::numeric(12,2),
          'editing 2 lots down to half a lot recomputes the total to $22.00');
select is((select unit_price_ex_gst from public.laundry_order_lot_prices
            where order_id = 'd0000000-0000-0000-0000-000000000020'), 40.00::numeric(12,2),
          'and keeps the unit price it was booked at');

-- ------------------------------------------------------------- the charge --
-- A charge snapshot and an invoice line hold numeric(12,2) quantities already;
-- this proves the column a lot line lands in keeps half a lot.
select is((select pg_catalog.format_type(atttypid, atttypmod) from pg_attribute
            where attrelid = 'public.job_charge_snapshots'::regclass and attname = 'quantity'),
          'numeric(12,2)', 'a job charge holds a quantity of 1.5 without rounding it');

select * from finish();
rollback;
