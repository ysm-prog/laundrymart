-- Proof: a draft's lines can be edited as one set, only by the billing roles, and
-- a rebuild keeps the edit (0071).
begin;
select plan(24);

insert into auth.users (id, email) values
  ('e1111111-1111-1111-1111-111111111111','owner@example.com'),
  ('e2222222-2222-2222-2222-222222222222','round@example.com'),
  ('e3333333-3333-3333-3333-333333333333','elsewhere@example.com');
insert into public.tenants (id, name) values
  ('eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Edit Laundry'), ('ebbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Other Laundry');
insert into public.memberships (user_id, tenant_id, role) values
  ('e1111111-1111-1111-1111-111111111111','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','super_admin'),
  ('e2222222-2222-2222-2222-222222222222','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','board'),
  ('e3333333-3333-3333-3333-333333333333','ebbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','super_admin');
insert into public.customers (id, tenant_id, customer_number, business_name) values
  ('ec000000-0000-0000-0000-00000000000a','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','CUST00001','Acme');
insert into public.invoices (id, tenant_id, customer_id, invoice_number, invoice_type, status) values
  ('ed000000-0000-0000-0000-00000000000a','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','ec000000-0000-0000-0000-00000000000a','INV1','consolidated','draft'),
  ('ed000000-0000-0000-0000-00000000000b','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','ec000000-0000-0000-0000-00000000000a','INV2','manual','draft');
insert into public.invoice_lines (id, tenant_id, invoice_id, description, quantity, unit_price, amount, taxable, origin, sequence) values
  ('ee000000-0000-0000-0000-000000000001','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','ed000000-0000-0000-0000-00000000000a','Towels',100,0.44,44,true,'job',1),
  ('ee000000-0000-0000-0000-000000000002','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','ed000000-0000-0000-0000-00000000000a','Typed',1,10,10,false,'manual',2),
  ('ee000000-0000-0000-0000-000000000003','eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','ed000000-0000-0000-0000-00000000000b','Other invoice',100,0.44,44,true,'manual',1);

create function pg_temp.edit(line text, q numeric, p numeric, a numeric, wq numeric, wp numeric, wa numeric)
returns jsonb language sql as $$
  select jsonb_build_object('id', 'ee000000-0000-0000-0000-00000000000' || line, 'quantity', q, 'unit_price', p,
    'amount', a, 'was_quantity', wq, 'was_unit_price', wp, 'was_amount', wa) $$;

set local role authenticated;
set local "request.jwt.claim.sub" = 'e1111111-1111-1111-1111-111111111111';

select is(public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000a',
  jsonb_build_array(pg_temp.edit('1',95,0.40,38,100,0.44,44), pg_temp.edit('2',2,10,20,1,10,10))), 2,
  'the owner saves two lines at once');
select results_eq($$select quantity, unit_price, amount, generated_quantity, generated_unit_price, generated_amount
  from public.invoice_lines where id = 'ee000000-0000-0000-0000-000000000001'$$,
  $$values (95.00, 0.40, 38.00, 100.00, 0.44, 44.00)$$, 'a job line takes the edit and remembers what it was');
select ok((select generated_quantity is null and amount = 20 from public.invoice_lines
  where id = 'ee000000-0000-0000-0000-000000000002'), 'a typed line has nothing to remember');
select results_eq($$select subtotal, tax_amount, total from public.invoices where invoice_number = 'INV1'$$,
  $$values (58.00, 3.45, 58.00)$$, 'subtotal, GST and total follow, with GST only on the taxable line');
select is((select amount from public.invoice_lines where id = 'ee000000-0000-0000-0000-000000000003'), 44.00,
  'another invoice is untouched');

-- All or nothing.
select throws_like($$select public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000a',
  jsonb_build_array(pg_temp.edit('2',3,10,30,2,10,20), pg_temp.edit('1',90,0.40,36,100,0.44,44)))$$,
  'This invoice changed while you were editing%', 'an edit made against old figures is refused');
select is((select amount from public.invoice_lines where id = 'ee000000-0000-0000-0000-000000000002'), 20.00,
  'and takes the rest of the set back with it');
select throws_like($$select public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000a',
  jsonb_build_array(pg_temp.edit('3',1,1,1,100,0.44,44)))$$, 'This invoice changed%',
  'a line on another invoice cannot be reached through this one');
select throws_like($$select public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000a',
  jsonb_build_array(pg_temp.edit('2',-1,10,10,2,10,20)))$$, 'Every line needs%', 'a negative is refused');

-- The rebuild.
select is(public.replace_job_invoice_lines('ed000000-0000-0000-0000-00000000000a', '[]', '[]'), false,
  'a rebuild that did not see the adjustment is turned away');
select is((select count(*)::int from public.invoice_lines where invoice_id = 'ed000000-0000-0000-0000-00000000000a'), 2,
  'and has written nothing');
select is(public.replace_job_invoice_lines('ed000000-0000-0000-0000-00000000000a', '[]',
  '[{"id":"ee000000-0000-0000-0000-000000000001","quantity":95,"unit_price":0.41,"amount":38}]'), false,
  'so is one that read it before it moved');
select is(public.replace_job_invoice_lines('ed000000-0000-0000-0000-00000000000a',
  '[{"description":"Towels","charge_type":"wash_only","quantity":145,"unit_price":0.40,"amount":58,"taxable":true,"sequence":1,
     "generated_quantity":150,"generated_unit_price":0.44,"generated_amount":66}]',
  '[{"id":"ee000000-0000-0000-0000-000000000001","quantity":95,"unit_price":0.4,"amount":38}]'), true,
  'one that carried it forward goes through');
select results_eq($$select description, quantity, generated_quantity, origin, created_by from public.invoice_lines
  where invoice_id = 'ed000000-0000-0000-0000-00000000000a' order by sequence, description$$,
  $$values ('Towels', 145.00, 150.00, 'job', 'e1111111-1111-1111-1111-111111111111'::uuid),
           ('Typed', 2.00, null::numeric, 'manual', null::uuid)$$, 'with the job line swapped and the typed line kept');
select lives_ok($$select public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000a',
  (select jsonb_agg(jsonb_build_object('id',id,'quantity',150,'unit_price',0.44,'amount',66,
    'was_quantity',quantity,'was_unit_price',unit_price,'was_amount',amount)) from public.invoice_lines where origin='job'))$$,
  'typing the original figures back is allowed');
select is((select count(*)::int from public.invoice_lines where generated_quantity is not null), 0,
  'and the line no longer reads as adjusted');

-- Who may.
set local "request.jwt.claim.sub" = 'e2222222-2222-2222-2222-222222222222';
select throws_like($$select public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000b',
  jsonb_build_array(pg_temp.edit('3',1,1,1,100,0.44,44)))$$, '%could not be found%', 'a delivery round cannot');
select throws_like($$select public.replace_job_invoice_lines('ed000000-0000-0000-0000-00000000000b','[]','[]')$$,
  '%could not be found%', 'by either door');
set local "request.jwt.claim.sub" = 'e3333333-3333-3333-3333-333333333333';
select throws_like($$select public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000b',
  jsonb_build_array(pg_temp.edit('3',1,1,1,100,0.44,44)))$$, '%could not be found%', 'nor can another laundry''s owner');
reset role;
select is((select amount from public.invoice_lines where id = 'ee000000-0000-0000-0000-000000000003'), 44.00,
  'and none of them changed it');
select ok(not has_function_privilege('anon','public.save_invoice_line_edits(uuid,jsonb)','execute'), 'nor anybody signed out');

-- A closed invoice is closed.
update public.invoices set status = 'void' where invoice_number = 'INV2';
set local role authenticated;
set local "request.jwt.claim.sub" = 'e1111111-1111-1111-1111-111111111111';
select throws_like($$select public.save_invoice_line_edits('ed000000-0000-0000-0000-00000000000b',
  jsonb_build_array(pg_temp.edit('3',1,1,1,100,0.44,44)))$$, '%no longer a draft%', 'a line cannot be edited once the invoice is closed');
select throws_like($$select public.replace_job_invoice_lines('ed000000-0000-0000-0000-00000000000b','[]','[]')$$,
  '%no longer a draft%', 'nor rebuilt');
reset role;
select throws_ok($$insert into public.invoice_lines (tenant_id, invoice_id, description, generated_quantity)
  values ('eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','ed000000-0000-0000-0000-00000000000a','Half',1)$$, '23514', null,
  'half a memory is refused');

select * from finish();
rollback;
