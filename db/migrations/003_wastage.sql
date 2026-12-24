create function record_wastage(p_outlet uuid, p_ing uuid, p_qty numeric) returns void language plpgsql as $$
declare i ingredients; begin
  if p_qty<=0 then raise exception 'qty must be positive'; end if;
  select * into i from ingredients where id=p_ing;
  if not found then raise exception 'ingredient not found'; end if;
  perform 1 from outlets where id=p_outlet and org_id=i.org_id;
  if not found then raise exception 'outlet not found'; end if;
  insert into stock_movements(org_id,outlet_id,ingredient_id,qty,kind,cost) values (i.org_id,p_outlet,p_ing,-p_qty,'wastage',p_qty*i.avg_cost); end $$;
