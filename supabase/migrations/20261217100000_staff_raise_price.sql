-- Staff may RAISE the price of a phone/accessory at checkout, but not lower it (2026-12-17, owner request).
-- Lower prices go through the discount (limited by pos_settings.staff_discount_percent). Owner/manager unchanged.
do $$
declare d text; old text := 'if not privileged and price<>standard then raise exception ''Only the owner or a manager can change the price of %'', label;end if;';
begin
  select pg_get_functiondef('public.complete_pos_sale(uuid,text,jsonb,integer,jsonb,uuid,text,text,uuid,text,jsonb)'::regprocedure) into d;
  if position(old in d) = 0 then raise exception 'complete_pos_sale price check not found — function changed, update this migration'; end if;
  d := replace(d, old, 'if not privileged and price<standard then raise exception ''Staff cannot lower the price of % (shop price ¥%). Use the discount button.'', label, standard;end if;');
  execute d;
end $$;
