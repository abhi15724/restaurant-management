-- Dish soft-delete, kitchen status, staff invites, per-device invoice series.
alter table menu_items add column active boolean not null default true;
alter table orders add column kot_status text not null default 'new' check (kot_status in ('new','preparing','ready','served'));
create function chk_active() returns trigger language plpgsql as $$ begin
  if not (select active from menu_items where id=new.menu_item_id) then raise exception 'dish unavailable'; end if; return new; end $$;
create trigger order_items_active before insert on order_items for each row execute function chk_active();
create table invites(org_id uuid not null references orgs, email text not null, role text not null check (role in ('manager','cashier','chef')), primary key(org_id,email));
create table devices(org_id uuid not null references orgs, outlet_id uuid not null references outlets, code int not null, primary key(outlet_id,code));
alter table invites enable row level security; create policy tenant on invites using (org_id in (select app_orgs())) with check (org_id in (select app_orgs()));
alter table devices enable row level security; create policy tenant on devices using (org_id in (select app_orgs())) with check (org_id in (select app_orgs()));
create function register_device(p_outlet uuid) returns int language plpgsql as $$ declare o outlets; c int; begin
  select * into o from outlets where id=p_outlet for update; if not found then raise exception 'outlet not found'; end if;
  select coalesce(max(code),0)+1 into c from devices where outlet_id=p_outlet; insert into devices values (o.org_id,p_outlet,c); return c; end $$;
-- Trusts the email passed in: the API takes it from a verified token. Only safe if your auth provider verifies emails.
create function accept_invites(p_email text) returns int language plpgsql security definer set search_path=public as $$ declare n int; begin
  if app_uid() is null then raise exception 'not authenticated'; end if;
  insert into members(user_id,org_id,role) select app_uid(),org_id,role from invites where email=lower(p_email) on conflict do nothing;
  get diagnostics n = row_count; delete from invites where email=lower(p_email); return n; end $$;
drop function create_bill_idem(uuid,uuid,jsonb,numeric,text);
-- With p_device, the invoice number is {prefix}-D{device}-{n} (a per-device series) and the outlet's shared counter is not consumed.
create function create_bill_idem(p_outlet uuid, p_client uuid, p_items jsonb, p_discount numeric, p_mode text, p_device int default null, p_n int default null) returns uuid language plpgsql as $$
declare oid uuid; tot numeric; o outlets; begin
  select id into oid from orders where outlet_id=p_outlet and client_id=p_client; if found then return oid; end if;
  tot:=bill_total(p_outlet,p_items,p_discount); if tot is null then raise exception 'outlet not found'; end if;
  if p_device is not null then
    perform 1 from devices where outlet_id=p_outlet and code=p_device; if not found then raise exception 'unknown device'; end if;
    if p_n is null or p_n<1 then raise exception 'invalid invoice counter'; end if; end if;
  oid:=create_bill(p_outlet,p_items,p_discount,jsonb_build_array(jsonb_build_object('mode',p_mode,'amount',tot)));
  update orders set client_id=p_client where id=oid;
  if p_device is not null then select * into o from outlets where id=p_outlet;
    update orders set invoice_no=o.invoice_prefix||'-D'||p_device||'-'||lpad(p_n::text,5,'0') where id=oid;
    update outlets set invoice_seq=invoice_seq-1 where id=p_outlet; end if;
  return oid; end $$;
