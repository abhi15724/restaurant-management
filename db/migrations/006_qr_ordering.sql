-- QR table ordering. Guests have no account: they only reach SECURITY DEFINER functions, and only with a valid signed table token (checked by the API).
create table dining_tables(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, outlet_id uuid not null references outlets,
  label text not null check (label ~ '^[A-Za-z0-9 -]{1,20}$'), active boolean not null default true, qr_version int not null default 1, unique(outlet_id,label));
alter table dining_tables enable row level security; create policy tenant on dining_tables using (org_id in (select app_orgs())) with check (org_id in (select app_orgs()));
alter table tickets add column source text not null default 'staff' check (source in ('staff','guest')), add column confirmed boolean not null default true;
alter table tabs add column bill_requested_at timestamptz;

create function public_menu(p_table uuid, p_ver int) returns jsonb language plpgsql security definer set search_path=public stable as $$ declare d dining_tables; begin
  select * into d from dining_tables where id=p_table and active and qr_version=p_ver; if not found then raise exception 'invalid table code'; end if;
  return jsonb_build_object('outlet',(select name from outlets where id=d.outlet_id),'table',d.label,
    'items',(select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'price',m.price) order by m.name),'[]'::jsonb) from menu_items m where m.org_id=d.org_id and m.active)); end $$;
-- Limits: <=20 lines, qty 1-10, 3 guest orders/minute/table. A table's first guest order waits for staff confirmation; later ones go straight to the kitchen.
create function public_order(p_table uuid, p_ver int, p_items jsonb) returns table(r_kot int, r_confirmed boolean) language plpgsql security definer set search_path=public as $$
declare d dining_tables; tk uuid; conf boolean; n int; begin
  select * into d from dining_tables where id=p_table and active and qr_version=p_ver; if not found then raise exception 'invalid table code'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 or jsonb_array_length(p_items)>20 then raise exception 'invalid items'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) i where coalesce((i->>'qty')::numeric,0) not between 1 and 10) then raise exception 'quantity must be 1 to 10'; end if;
  select count(*) into n from tickets k join tabs t on t.id=k.tab_id where t.outlet_id=d.outlet_id and t.label=d.label and k.source='guest' and k.created_at>now()-interval '1 minute';
  if n>=3 then raise exception 'please wait a moment before ordering again'; end if;
  tk:=fire_ticket(d.outlet_id,d.label,p_items);
  conf:=exists (select 1 from tickets k join tabs t on t.id=k.tab_id where t.outlet_id=d.outlet_id and t.label=d.label and t.status='open' and k.id<>tk and k.status<>'void' and k.confirmed);
  update tickets set source='guest', confirmed=conf where id=tk;
  return query select k.kot_no, k.confirmed from tickets k where k.id=tk; end $$;
create function public_status(p_table uuid, p_ver int) returns table(kot_no int, status text, confirmed boolean) language sql security definer set search_path=public stable as $$
  select k.kot_no,k.status,k.confirmed from dining_tables d join tabs t on t.outlet_id=d.outlet_id and t.label=d.label and t.status='open' join tickets k on k.tab_id=t.id
  where d.id=p_table and d.active and d.qr_version=p_ver order by k.kot_no $$;
create function public_request_bill(p_table uuid, p_ver int) returns void language plpgsql security definer set search_path=public as $$ declare d dining_tables; begin
  select * into d from dining_tables where id=p_table and active and qr_version=p_ver; if not found then raise exception 'invalid table code'; end if;
  update tabs set bill_requested_at=now() where outlet_id=d.outlet_id and label=d.label and status='open';
  if not found then raise exception 'no open order for this table'; end if; end $$;
create function confirm_ticket(p_ticket uuid, p_ok boolean) returns void language plpgsql as $$ declare k tickets; begin
  select * into k from tickets where id=p_ticket for update; if not found then raise exception 'ticket not found'; end if;
  if my_role(k.org_id) not in ('owner','manager','cashier') then raise exception 'not allowed'; end if;
  if k.confirmed then raise exception 'already confirmed'; end if;
  if p_ok then update tickets set confirmed=true where id=p_ticket;
  else update tickets set status='void' where id=p_ticket;
    insert into audit_log(org_id,user_id,action,detail) values (k.org_id,app_uid(),'reject_guest_order',jsonb_build_object('ticket',p_ticket)); end if; end $$;
-- settle_tab now ignores void and unconfirmed tickets, and refuses while guest orders await confirmation.
create or replace function settle_tab(p_outlet uuid, p_label text, p_client uuid, p_discount numeric, p_mode text, p_device int default null, p_n int default null) returns uuid language plpgsql as $$
declare t tabs; items jsonb; oid uuid; begin
  select * into t from tabs where outlet_id=p_outlet and label=p_label and status='open' for update;
  if not found then select id into oid from orders where outlet_id=p_outlet and client_id=p_client; if found then return oid; end if; raise exception 'no open tab for %', p_label; end if;
  if exists (select 1 from tickets where tab_id=t.id and not confirmed and status<>'void') then raise exception 'tab has pending guest orders; confirm or reject them first'; end if;
  select jsonb_agg(jsonb_build_object('menu_item_id',menu_item_id,'qty',q)) into items from
    (select ti.menu_item_id, sum(ti.qty) q from ticket_items ti join tickets k on k.id=ti.ticket_id where k.tab_id=t.id and k.status<>'void' and k.confirmed group by 1) x;
  if items is null then raise exception 'tab has no items'; end if;
  oid:=create_bill_idem(p_outlet,p_client,items,p_discount,p_mode,p_device,p_n);
  update tabs set status='billed', order_id=oid where id=t.id; update orders set kot_status='served' where id=oid; return oid; end $$;
