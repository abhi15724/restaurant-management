-- Guest pays the restaurant's own UPI ID directly (the platform never holds funds). Staff confirm receipt, which then bills the table.
alter table outlets add column upi_vpa text check (upi_vpa is null or upi_vpa ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z]{2,32}$');
create table tab_payments(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, outlet_id uuid not null references outlets, tab_id uuid not null references tabs,
  label text not null, amount numeric not null check (amount>0), ref text not null, status text not null default 'initiated' check (status in ('initiated','claimed','confirmed','cancelled')),
  utr text check (utr is null or utr ~ '^[A-Za-z0-9]{6,22}$'), order_id uuid references orders, created_at timestamptz not null default now(), claimed_at timestamptz);
create unique index tab_payments_utr_uq on tab_payments(org_id, upper(utr)) where utr is not null and status in ('claimed','confirmed');
alter table tab_payments enable row level security; create policy tenant on tab_payments using (org_id in (select app_orgs())) with check (org_id in (select app_orgs()));
create function tab_items(p_tab uuid) returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object('menu_item_id',menu_item_id,'qty',q)) from
  (select ti.menu_item_id, sum(ti.qty) q from ticket_items ti join tickets k on k.id=ti.ticket_id where k.tab_id=p_tab and k.status<>'void' and k.confirmed group by 1) x $$;
-- Freezes the amount (incl. GST) at request time; a new request cancels earlier unpaid ones.
create function public_pay_quote(p_table uuid, p_ver int) returns table(r_id uuid, r_amount numeric, r_vpa text, r_payee text, r_ref text, r_label text) language plpgsql security definer set search_path=public as $$
declare d dining_tables; o outlets; t tabs; items jsonb; amt numeric; pid uuid; begin
  select * into d from dining_tables where id=p_table and active and qr_version=p_ver; if not found then raise exception 'invalid table code'; end if;
  select * into o from outlets where id=d.outlet_id; if o.upi_vpa is null then raise exception 'online payment is not set up for this restaurant'; end if;
  select * into t from tabs where outlet_id=d.outlet_id and label=d.label and status='open' for update; if not found then raise exception 'no open order for this table'; end if;
  if exists (select 1 from tickets where tab_id=t.id and not confirmed and status<>'void') then raise exception 'staff is still confirming your order'; end if;
  items:=tab_items(t.id); if items is null then raise exception 'no items to pay for'; end if;
  amt:=bill_total(o.id,items,0);
  update tab_payments set status='cancelled' where tab_id=t.id and status='initiated';
  insert into tab_payments(org_id,outlet_id,tab_id,label,amount,ref) values (o.org_id,o.id,t.id,d.label,amt,'') returning id into pid;
  update tab_payments set ref=upper(substr(replace(pid::text,'-',''),1,12)) where id=pid;
  return query select pp.id,pp.amount,o.upi_vpa,coalesce((select legal_name from orgs where id=o.org_id),o.name),pp.ref,d.label from tab_payments pp where pp.id=pid; end $$;
create function public_mark_paid(p_table uuid, p_ver int, p_utr text) returns void language plpgsql security definer set search_path=public as $$
declare d dining_tables; pay tab_payments; begin
  select * into d from dining_tables where id=p_table and active and qr_version=p_ver; if not found then raise exception 'invalid table code'; end if;
  select pp.* into pay from tab_payments pp join tabs t on t.id=pp.tab_id where pp.outlet_id=d.outlet_id and pp.label=d.label and t.status='open' and pp.status='initiated' order by pp.created_at desc limit 1 for update of pp;
  if not found then raise exception 'no payment request found; tap Pay again'; end if;
  if coalesce(trim(p_utr),'')<>'' and exists (select 1 from tab_payments x where x.org_id=pay.org_id and upper(x.utr)=upper(trim(p_utr)) and x.status in ('claimed','confirmed')) then raise exception 'this payment reference was already used'; end if;
  update tab_payments set status='claimed', claimed_at=now(), utr=nullif(trim(p_utr),'') where id=pay.id; end $$;
create function public_payment_status(p_table uuid, p_ver int) returns table(status text, amount numeric) language sql security definer set search_path=public stable as $$
  select pp.status,pp.amount from tab_payments pp join dining_tables d on d.outlet_id=pp.outlet_id and d.label=pp.label where d.id=p_table and d.active and d.qr_version=p_ver and pp.created_at>now()-interval '3 hours' order by pp.created_at desc limit 1 $$;
-- Staff action after checking their own UPI app/bank. Refuses if the order changed since the amount was quoted.
create function confirm_payment(p_payment uuid, p_ok boolean) returns uuid language plpgsql as $$
declare pay tab_payments; t tabs; oid uuid; begin
  select * into pay from tab_payments where id=p_payment for update; if not found then raise exception 'payment not found'; end if;
  if my_role(pay.org_id) not in ('owner','manager','cashier') then raise exception 'not allowed'; end if;
  if pay.status<>'claimed' then raise exception 'payment is not awaiting confirmation'; end if;
  if not p_ok then update tab_payments set status='cancelled' where id=p_payment;
    insert into audit_log(org_id,user_id,action,detail) values (pay.org_id,app_uid(),'payment_not_received',jsonb_build_object('payment',p_payment,'utr',pay.utr)); return null; end if;
  select * into t from tabs where id=pay.tab_id; if t.status<>'open' then raise exception 'tab already billed'; end if;
  if bill_total(pay.outlet_id,tab_items(t.id),0) is distinct from pay.amount then raise exception 'order changed after the payment request; ask the guest to pay again'; end if;
  oid:=settle_tab(pay.outlet_id,t.label,pay.id,0,'upi');
  update tab_payments set status='confirmed', order_id=oid where id=p_payment;
  insert into audit_log(org_id,user_id,action,detail) values (pay.org_id,app_uid(),'payment_confirmed',jsonb_build_object('payment',p_payment,'utr',pay.utr,'amount',pay.amount)); return oid; end $$;
