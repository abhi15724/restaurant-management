-- 1) Single-use invite codes (no dependence on email verification). 2) GST invoice guards + gap report. 3) Table tabs: kitchen tickets before payment.
alter table invites add column code text not null default replace(gen_random_uuid()::text,'-','');
create unique index invites_code_uq on invites(code);
create function accept_invite_code(p_code text) returns text language plpgsql security definer set search_path=public as $$ declare i invites; begin
  if app_uid() is null then raise exception 'not authenticated'; end if;
  select * into i from invites where code=p_code for update; if not found then raise exception 'invalid or used invite'; end if;
  insert into members(user_id,org_id,role) values (app_uid(),i.org_id,i.role) on conflict do nothing;
  delete from invites where code=p_code; return i.role; end $$;

alter table orgs add column legal_name text, add column address text;
alter table orgs add constraint gstin_fmt check (gstin is null or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
alter table orgs add constraint fssai_fmt check (fssai is null or fssai ~ '^[0-9]{14}$');
alter table outlets add constraint rate_rng check (gst_rate between 0 and 28);
alter table orders add constraint invoice_fmt check (invoice_no ~ '^[A-Za-z0-9/-]{1,16}$'); -- GST Rule 46: max 16 chars, alphanumeric, hyphen, slash
create or replace function create_org(p_name text, p_outlet text, p_prefix text) returns uuid language plpgsql security definer set search_path=public as $$
declare o uuid; begin
  if app_uid() is null then raise exception 'not authenticated'; end if;
  if p_prefix !~ '^[A-Za-z0-9]{1,6}$' then raise exception 'invoice prefix must be 1-6 letters or digits'; end if;
  insert into orgs(name) values (p_name) returning id into o; insert into members values (app_uid(), o, 'owner');
  insert into outlets(org_id,name,invoice_prefix) values (o,p_outlet,p_prefix); return o; end $$;
-- Missing numbers in each device series (gaps must be explained to an auditor: e.g. unsynced or failed bills).
create function invoice_gaps(p_outlet uuid) returns table(device int, missing int) language sql stable as $$
  with n as (select (m)[1]::int d, (m)[2]::int n from (select regexp_match(invoice_no,'-D([0-9]+)-([0-9]+)$') m from orders where outlet_id=p_outlet) s where m is not null)
  select d, g from (select d, generate_series(1,max(n)) g, array_agg(n) have from n group by d) x where not (g = any(have)) order by 1,2 $$;

create table tabs(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, outlet_id uuid not null references outlets, label text not null,
  status text not null default 'open' check (status in ('open','billed')), order_id uuid references orders, created_at timestamptz not null default now());
create unique index tabs_open_uq on tabs(outlet_id,label) where status='open';
create table tickets(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, outlet_id uuid not null references outlets, tab_id uuid not null references tabs,
  kot_no int not null, status text not null default 'new' check (status in ('new','preparing','ready','served','void')), created_at timestamptz not null default now());
create table ticket_items(org_id uuid not null references orgs, ticket_id uuid not null references tickets, menu_item_id uuid not null references menu_items, qty numeric not null check (qty>0));
do $$ declare t text; begin foreach t in array array['tabs','tickets','ticket_items'] loop
  execute format('alter table %I enable row level security', t);
  execute format('create policy tenant on %I using (org_id in (select app_orgs())) with check (org_id in (select app_orgs()))', t); end loop; end $$;
create function fire_ticket(p_outlet uuid, p_label text, p_items jsonb) returns uuid language plpgsql as $$
declare o outlets; t uuid; k int; tk uuid; begin
  select * into o from outlets where id=p_outlet for update;
  if not found then raise exception 'outlet not found'; end if;
  if coalesce(trim(p_label),'')='' then raise exception 'table label required'; end if;
  select id into t from tabs where outlet_id=p_outlet and label=p_label and status='open';
  if t is null then insert into tabs(org_id,outlet_id,label) values (o.org_id,p_outlet,p_label) returning id into t; end if;
  select coalesce(max(kot_no),0)+1 into k from tickets where tab_id=t;
  insert into tickets(org_id,outlet_id,tab_id,kot_no) values (o.org_id,p_outlet,t,k) returning id into tk;
  insert into ticket_items select o.org_id,tk,m.id,(i->>'qty')::numeric from jsonb_array_elements(p_items) i join menu_items m on m.id=(i->>'menu_item_id')::uuid and m.active;
  if (select count(*) from ticket_items where ticket_id=tk) <> jsonb_array_length(p_items) or jsonb_array_length(p_items)=0 then raise exception 'invalid items'; end if;
  return tk; end $$;
create function void_ticket(p_ticket uuid, p_reason text) returns void language plpgsql as $$ declare k tickets; begin
  select * into k from tickets where id=p_ticket for update; if not found then raise exception 'ticket not found'; end if;
  if my_role(k.org_id) not in ('owner','manager') then raise exception 'void needs manager'; end if;
  if coalesce(trim(p_reason),'')='' then raise exception 'reason required'; end if;
  if exists (select 1 from tabs where id=k.tab_id and status='billed') then raise exception 'tab already billed'; end if;
  update tickets set status='void' where id=p_ticket;
  insert into audit_log(org_id,user_id,action,detail) values (k.org_id,app_uid(),'void_ticket',jsonb_build_object('ticket',p_ticket,'reason',p_reason)); end $$;
-- Bills every non-void ticket on the table's open tab. Replay-safe by client id; the tab row lock stops double-settling.
create function settle_tab(p_outlet uuid, p_label text, p_client uuid, p_discount numeric, p_mode text, p_device int default null, p_n int default null) returns uuid language plpgsql as $$
declare t tabs; items jsonb; oid uuid; begin
  select * into t from tabs where outlet_id=p_outlet and label=p_label and status='open' for update;
  if not found then select id into oid from orders where outlet_id=p_outlet and client_id=p_client; if found then return oid; end if; raise exception 'no open tab for %', p_label; end if;
  select jsonb_agg(jsonb_build_object('menu_item_id',menu_item_id,'qty',q)) into items from
    (select ti.menu_item_id, sum(ti.qty) q from ticket_items ti join tickets k on k.id=ti.ticket_id where k.tab_id=t.id and k.status<>'void' group by 1) x;
  if items is null then raise exception 'tab has no items'; end if;
  oid:=create_bill_idem(p_outlet,p_client,items,p_discount,p_mode,p_device,p_n);
  update tabs set status='billed', order_id=oid where id=t.id; update orders set kot_status='served' where id=oid; return oid; end $$;
