-- Idempotent billing for offline sync + GST register. bill_total mirrors create_bill's tax formula (keep in sync).
alter table orders add column client_id uuid;
create unique index orders_client_uq on orders(outlet_id, client_id);
create function bill_total(p_outlet uuid, p_items jsonb, p_discount numeric) returns numeric language sql stable as $$
  select (x.s-p_discount)+round((x.s-p_discount)*o.gst_rate/100,2) from outlets o,
  lateral (select coalesce(sum(m.price*(i->>'qty')::numeric),0) s from jsonb_array_elements(p_items) i join menu_items m on m.id=(i->>'menu_item_id')::uuid) x
  where o.id=p_outlet $$;
create function create_bill_idem(p_outlet uuid, p_client uuid, p_items jsonb, p_discount numeric, p_mode text) returns uuid language plpgsql as $$
declare oid uuid; tot numeric; begin
  select id into oid from orders where outlet_id=p_outlet and client_id=p_client;
  if found then return oid; end if;
  tot:=bill_total(p_outlet,p_items,p_discount);
  if tot is null then raise exception 'outlet not found'; end if;
  oid:=create_bill(p_outlet,p_items,p_discount,jsonb_build_array(jsonb_build_object('mode',p_mode,'amount',tot)));
  update orders set client_id=p_client where id=oid; return oid; end $$;
create function gst_summary(p_outlet uuid, p_from date, p_to date) returns table(day date, invoices bigint, taxable numeric, cgst numeric, sgst numeric, total numeric) language sql stable as $$
  select created_at::date, count(*), sum(subtotal-discount), sum(cgst), sum(sgst), sum(total) from orders
  where outlet_id=p_outlet and created_at::date between p_from and p_to group by 1 order by 1 $$;
