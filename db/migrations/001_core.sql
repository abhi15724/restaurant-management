-- Multi-tenant restaurant core. Tenant = org. RLS enforces isolation; app sets app.user_id per request.
create function app_uid() returns uuid language sql stable as $$ select nullif(current_setting('app.user_id', true),'')::uuid $$;
create table orgs(id uuid primary key default gen_random_uuid(), name text not null, gstin text, fssai text);
create table outlets(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, name text not null,
  invoice_prefix text not null, invoice_seq int not null default 0, gst_rate numeric not null default 5);
create table members(user_id uuid not null, org_id uuid not null references orgs,
  role text not null check (role in ('owner','manager','cashier','chef')), primary key(user_id, org_id));
create function app_orgs() returns setof uuid language sql stable security definer set search_path=public as
  $$ select org_id from members where user_id = app_uid() $$;
create function my_role(p_org uuid) returns text language sql stable security definer set search_path=public as
  $$ select role from members where user_id = app_uid() and org_id = p_org $$;

create table ingredients(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, name text not null, unit text not null, avg_cost numeric not null default 0);
create table menu_items(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, name text not null, price numeric not null check (price>=0));
create table recipe_items(org_id uuid not null references orgs, menu_item_id uuid not null references menu_items, ingredient_id uuid not null references ingredients, qty numeric not null check (qty>0), primary key(menu_item_id, ingredient_id));
create table orders(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, outlet_id uuid not null references outlets,
  invoice_no text not null, subtotal numeric not null, discount numeric not null default 0, cgst numeric not null, sgst numeric not null, total numeric not null,
  status text not null default 'paid', created_at timestamptz not null default now(), unique(outlet_id, invoice_no));
create table order_items(org_id uuid not null references orgs, order_id uuid not null references orders, menu_item_id uuid not null references menu_items, qty numeric not null, price numeric not null);
create table payments(org_id uuid not null references orgs, order_id uuid not null references orders, mode text not null check (mode in ('cash','card','upi')), amount numeric not null);
-- Append-only: stock is always the sum of movements. qty signed, cost positive money value.
create table stock_movements(id bigserial primary key, org_id uuid not null references orgs, outlet_id uuid not null references outlets, ingredient_id uuid not null references ingredients,
  qty numeric not null, kind text not null check (kind in ('purchase','sale','wastage','adjustment')), cost numeric not null default 0, ref_id uuid, at timestamptz not null default now());
create table expenses(id bigserial primary key, org_id uuid not null references orgs, outlet_id uuid not null references outlets, category text not null, amount numeric not null check (amount>=0), on_date date not null default current_date);
create table staff(id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, outlet_id uuid not null references outlets, name text not null,
  monthly_salary numeric not null, pf_pct numeric not null default 0, advances numeric not null default 0);
create table attendance(org_id uuid not null references orgs, staff_id uuid not null references staff, day date not null, present boolean not null default true, primary key(staff_id, day));
create table payroll_runs(org_id uuid not null references orgs, staff_id uuid not null references staff, month text not null, gross numeric not null, pf numeric not null, net numeric not null, unique(staff_id, month));
create table audit_log(id bigserial primary key, org_id uuid not null, user_id uuid, action text not null, detail jsonb, at timestamptz not null default now());

do $$ declare t text; begin
  for t in select table_name from information_schema.columns where table_schema='public' and column_name='org_id' loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (org_id in (select app_orgs())) with check (org_id in (select app_orgs()))', t);
  end loop; end $$;
alter table orgs enable row level security;
create policy tenant on orgs using (id in (select app_orgs()));

create view stock_levels with (security_invoker=true) as
  select outlet_id, ingredient_id, sum(qty) as qty from stock_movements group by 1,2;

create function create_org(p_name text, p_outlet text, p_prefix text) returns uuid language plpgsql security definer set search_path=public as $$
declare o uuid; begin
  if app_uid() is null then raise exception 'not authenticated'; end if;
  insert into orgs(name) values (p_name) returning id into o;
  insert into members values (app_uid(), o, 'owner');
  insert into outlets(org_id,name,invoice_prefix) values (o,p_outlet,p_prefix);
  return o; end $$;

create function record_purchase(p_outlet uuid, p_ing uuid, p_qty numeric, p_cost numeric) returns void language plpgsql as $$
declare i ingredients; held numeric; begin
  select * into i from ingredients where id=p_ing;
  if not found then raise exception 'ingredient not found'; end if;
  select greatest(coalesce(sum(qty),0),0) into held from stock_movements where ingredient_id=p_ing;
  update ingredients set avg_cost=(held*avg_cost+p_cost)/(held+p_qty) where id=p_ing;
  insert into stock_movements(org_id,outlet_id,ingredient_id,qty,kind,cost) values (i.org_id,p_outlet,p_ing,p_qty,'purchase',p_cost); end $$;

-- items: [{"menu_item_id":..,"qty":n}], payments: [{"mode":"upi","amount":n}]. GST split evenly CGST/SGST at outlet rate.
create function create_bill(p_outlet uuid, p_items jsonb, p_discount numeric, p_payments jsonb) returns uuid language plpgsql as $$
declare o outlets; sub numeric; tax numeric; tot numeric; paid numeric; oid uuid; seq int; r record; begin
  select * into o from outlets where id=p_outlet;
  if not found then raise exception 'outlet not found'; end if;
  if p_discount>0 and my_role(o.org_id) not in ('owner','manager') then raise exception 'discount needs manager'; end if;
  select coalesce(sum(m.price*(i->>'qty')::numeric),0) into sub from jsonb_array_elements(p_items) i join menu_items m on m.id=(i->>'menu_item_id')::uuid;
  if sub<=0 or p_discount<0 or p_discount>sub then raise exception 'invalid bill'; end if;
  tax:=round((sub-p_discount)*o.gst_rate/100,2); tot:=sub-p_discount+tax;
  select coalesce(sum((x->>'amount')::numeric),0) into paid from jsonb_array_elements(p_payments) x;
  if paid<>tot then raise exception 'payments % do not equal total %', paid, tot; end if;
  update outlets set invoice_seq=invoice_seq+1 where id=p_outlet returning invoice_seq into seq;
  insert into orders(org_id,outlet_id,invoice_no,subtotal,discount,cgst,sgst,total)
    values (o.org_id,p_outlet,o.invoice_prefix||'-'||lpad(seq::text,4,'0'),sub,p_discount,round(tax/2,2),tax-round(tax/2,2),tot) returning id into oid;
  for r in select (i->>'menu_item_id')::uuid mid, (i->>'qty')::numeric q from jsonb_array_elements(p_items) i loop
    insert into order_items select o.org_id,oid,m.id,r.q,m.price from menu_items m where m.id=r.mid;
    insert into stock_movements(org_id,outlet_id,ingredient_id,qty,kind,cost,ref_id)
      select o.org_id,p_outlet,ri.ingredient_id,-ri.qty*r.q,'sale',ri.qty*r.q*g.avg_cost,oid
      from recipe_items ri join ingredients g on g.id=ri.ingredient_id where ri.menu_item_id=r.mid;
  end loop;
  insert into payments select o.org_id,oid,x->>'mode',(x->>'amount')::numeric from jsonb_array_elements(p_payments) x;
  if p_discount>0 then insert into audit_log(org_id,user_id,action,detail) values (o.org_id,app_uid(),'discount',jsonb_build_object('order',oid,'amount',p_discount)); end if;
  return oid; end $$;

-- Pay = salary * min(days present,26)/26; PF % deducted; advances deducted from net. Salary cost booked as expense.
create function run_payroll(p_outlet uuid, p_month text) returns numeric language plpgsql as $$
declare o outlets; s record; d int; g numeric; pf numeric; total numeric:=0; begin
  select * into o from outlets where id=p_outlet;
  if not found then raise exception 'outlet not found'; end if;
  if my_role(o.org_id) not in ('owner','manager') then raise exception 'payroll needs manager'; end if;
  for s in select * from staff where outlet_id=p_outlet loop
    select count(*) into d from attendance where staff_id=s.id and present and to_char(day,'YYYY-MM')=p_month;
    g:=round(s.monthly_salary*least(d,26)/26,2); pf:=round(g*s.pf_pct/100,2);
    insert into payroll_runs values (o.org_id,s.id,p_month,g,pf,g-pf-s.advances);
    total:=total+g;
  end loop;
  insert into expenses(org_id,outlet_id,category,amount,on_date) values (o.org_id,p_outlet,'salary',total,(p_month||'-01')::date);
  return total; end $$;

-- Revenue is ex-tax. COGS = recipe cost of sales + wastage. Purchases are not expenses (they become COGS when consumed).
create function pnl(p_outlet uuid, p_from date, p_to date) returns table(revenue numeric, cogs numeric, expenses numeric, profit numeric) language sql stable as $$
  with r as (select coalesce(sum(subtotal-discount),0) v from orders where outlet_id=p_outlet and created_at::date between p_from and p_to),
       c as (select coalesce(sum(cost),0) v from stock_movements where outlet_id=p_outlet and kind in ('sale','wastage') and at::date between p_from and p_to),
       e as (select coalesce(sum(amount),0) v from expenses where outlet_id=p_outlet and on_date between p_from and p_to)
  select r.v,c.v,e.v,r.v-c.v-e.v from r,c,e $$;
