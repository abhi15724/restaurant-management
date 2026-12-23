-- Guest orders reach the kitchen immediately by default; an outlet can opt in to staff confirmation. Provisional table bill for the counter.
alter table outlets add column guest_confirm boolean not null default false;
create or replace function public_order(p_table uuid, p_ver int, p_items jsonb) returns table(r_kot int, r_confirmed boolean) language plpgsql security definer set search_path=public as $$
declare d dining_tables; tk uuid; conf boolean; n int; begin
  select * into d from dining_tables where id=p_table and active and qr_version=p_ver; if not found then raise exception 'invalid table code'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 or jsonb_array_length(p_items)>20 then raise exception 'invalid items'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) i where coalesce((i->>'qty')::numeric,0) not between 1 and 10) then raise exception 'quantity must be 1 to 10'; end if;
  select count(*) into n from tickets k join tabs t on t.id=k.tab_id where t.outlet_id=d.outlet_id and t.label=d.label and k.source='guest' and k.created_at>now()-interval '1 minute';
  if n>=3 then raise exception 'please wait a moment before ordering again'; end if;
  tk:=fire_ticket(d.outlet_id,d.label,p_items);
  conf:=not (select guest_confirm from outlets where id=d.outlet_id) or exists (select 1 from tickets k join tabs t on t.id=k.tab_id where t.outlet_id=d.outlet_id and t.label=d.label and t.status='open' and k.id<>tk and k.status<>'void' and k.confirmed);
  update tickets set source='guest', confirmed=conf where id=tk;
  return query select k.kot_no, k.confirmed from tickets k where k.id=tk; end $$;
-- Same maths as create_bill (tax on subtotal, CGST/SGST split). Lists only confirmed, non-void kitchen tickets.
create function tab_bill(p_outlet uuid, p_label text) returns jsonb language plpgsql stable as $$
declare t tabs; o outlets; g orgs; sub numeric; tax numeric; begin
  select * into t from tabs where outlet_id=p_outlet and label=p_label and status='open'; if not found then raise exception 'no open order for this table'; end if;
  select * into o from outlets where id=p_outlet; select * into g from orgs where id=o.org_id;
  select coalesce(sum(ti.qty*m.price),0) into sub from ticket_items ti join tickets k on k.id=ti.ticket_id join menu_items m on m.id=ti.menu_item_id where k.tab_id=t.id and k.status<>'void' and k.confirmed;
  tax:=round(sub*o.gst_rate/100,2);
  return jsonb_build_object('label',t.label,'gst_rate',o.gst_rate,'subtotal',sub,'cgst',round(tax/2,2),'sgst',tax-round(tax/2,2),'total',sub+tax,
    'legal_name',g.legal_name,'org_name',g.name,'address',g.address,'gstin',g.gstin,'fssai',g.fssai,
    'items',(select coalesce(jsonb_agg(jsonb_build_object('name',x.name,'qty',x.q,'price',x.price,'amount',x.q*x.price) order by x.name),'[]'::jsonb)
      from (select m.name,sum(ti.qty) q,m.price from ticket_items ti join tickets k on k.id=ti.ticket_id join menu_items m on m.id=ti.menu_item_id where k.tab_id=t.id and k.status<>'void' and k.confirmed group by m.id) x)); end $$;
