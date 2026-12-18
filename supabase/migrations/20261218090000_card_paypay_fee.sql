-- Credit card / PayPay: customer pays 5% extra on the part paid that way (owner 2026-12-18).
-- One receipt line 'Credit card / PayPay fee (5%)' (pos_sale_lines custom, not discounted), included in the total.
CREATE OR REPLACE FUNCTION public.complete_pos_sale(_shop uuid, _staff_code text, _items jsonb, _discount integer, _payments jsonb, _customer uuid, _customer_name text, _customer_phone text, _key uuid, _channel text DEFAULT 'in_store'::text, _shipping jsonb DEFAULT NULL::jsonb)
 RETURNS receipts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r receipts;p products;a accessories;staff profiles;sh shops;cfg pos_settings;item jsonb;pay jsonb;snaps jsonb:='[]';kind text;qty integer;price integer;standard integer;ld integer;base bigint:=0;gross bigint:=0;line_total bigint:=0;total bigint;goods_total bigint;paid bigint:=0;noncash bigint:=0;cash bigint:=0;cum bigint:=0;before_net bigint;net integer;privileged boolean;label text;method text;allowed text;
  ch text;plat text;is_cod boolean:=false;fee integer:=0;carr text;trk text;card_fee bigint:=0;pf bigint;
begin
if _key is null then raise exception 'Checkout identifier missing. Refresh the page and try again';end if;
select * into sh from shops where id=_shop;
if not found then raise exception 'Shop not found. Pick a shop and try again';end if;
if not coalesce(pos_shop_access(_shop),false) and not works_at_shop(_shop) then raise exception 'Your login is not allowed to sell at %', sh.name;end if;
perform pg_advisory_xact_lock(hashtextextended(_key::text,0));
select * into r from receipts where checkout_key=_key;
if found then if r.shop_id<>_shop or r.sold_by<>auth.uid() then raise exception 'This checkout was already used. Start a new sale';end if;return r;end if;
privileged:=has_role(auth.uid(),'owner') or has_role(auth.uid(),'manager');

perform check_staff_code(_staff_code);
select * into staff from profiles where staff_code=upper(btrim(_staff_code));
if not found then raise exception 'Staff code % was not found', upper(btrim(coalesce(_staff_code,'')));end if;
if not (privileged
        or has_role(staff.id,'owner') or has_role(staff.id,'manager')
        or staff.shop_id is null or staff.shop_id=_shop
        or exists(select 1 from staff_shops ss where ss.staff_id=staff.id and ss.shop_id=_shop)) then
  select string_agg(distinct s2.name, ', ') into allowed from shops s2
   where s2.id=staff.shop_id or s2.id in (select ss.shop_id from staff_shops ss where ss.staff_id=staff.id);
  raise exception '% (%) is not allowed to sell at %. Allowed shops: %', staff.name, staff.staff_code, sh.name, coalesce(allowed,'none');
end if;

-- sale type and shipping
ch:=coalesce(nullif(btrim(coalesce(_channel,'')),''),'in_store');
if ch not in ('in_store','online') then raise exception 'Sale type must be In-store or Online';end if;
if ch='online' then
  if _shipping is not null and jsonb_typeof(_shipping)<>'object' then raise exception 'Invalid shipping details';end if;
  plat:=left(nullif(btrim(coalesce(_shipping->>'platform','')),''),50);
  is_cod:=coalesce((_shipping->>'cod')::boolean,false);
  fee:=coalesce(nullif(_shipping->>'fee','')::int,0);
  if fee<0 or fee>100000 then raise exception 'Invalid shipping fee';end if;
  if not privileged and fee not in (0,1500,2000,2500) then raise exception 'Shipping fee must be ¥1,500, ¥2,000 or ¥2,500';end if;
  if is_cod and fee=0 then raise exception 'Pick the COD shipping fee (¥1,500, ¥2,000 or ¥2,500)';end if;
  carr:=nullif(btrim(coalesce(_shipping->>'carrier','')),'');
  trk:=nullif(upper(regexp_replace(coalesce(_shipping->>'tracking_number',''),'\s','','g')),'');
  if carr is not null and carr not in ('Japan Post','EMS','Yamato','Sagawa','Other') then raise exception 'Pick a valid carrier';end if;
  if trk is not null and (carr is null or trk !~ '^[A-Z0-9-]{4,40}$') then raise exception 'Enter the carrier and a valid tracking number';end if;
end if;

select * into cfg from pos_settings where shop_id=_shop;
if _customer is not null then
  select name,phone into _customer_name,_customer_phone from customers where id=_customer;
  if not found then raise exception 'Selected customer was not found. Pick the customer again';end if;
end if;
if jsonb_typeof(_items) is distinct from 'array' or jsonb_array_length(_items) not between 1 and 100 then raise exception 'Cart is empty or has more than 100 lines';end if;
if (select count(*) from jsonb_array_elements(_items) x where x->>'kind'<>'custom')<>(select count(distinct (x->>'kind')||':'||(x->>'id')) from jsonb_array_elements(_items) x where x->>'kind'<>'custom') then raise exception 'The same item is in the cart twice';end if;
perform id from products where id in(select (x->>'id')::uuid from jsonb_array_elements(_items) x where x->>'kind'='phone') order by id for update;
perform id from accessories where id in(select (x->>'id')::uuid from jsonb_array_elements(_items) x where x->>'kind'='accessory') order by id for update;
for item in select value from jsonb_array_elements(_items) loop
kind:=item->>'kind';qty:=(item->>'quantity')::int;price:=(item->>'price')::int;ld:=coalesce((item->>'discount')::int,0);
if qty is null or qty<1 or qty>10000 or price is null or price<0 then raise exception 'Invalid quantity or price in the cart';end if;
if kind='phone' then
  select * into p from products where id=(item->>'id')::uuid;
  if not found then raise exception 'Product not found in the stock list';end if;
  if p.status<>'in_stock' then raise exception 'Product % cannot be sold: its status is %', p.imei, p.status;end if;
  if p.current_shop_id is distinct from _shop then raise exception 'Product % is in stock at %, not at %', p.imei, coalesce((select name from shops where id=p.current_shop_id),'no shop'), sh.name;end if;
  if qty<>1 then raise exception 'Phone quantity must be 1';end if;
  if phone_reserved(p.id) then raise exception 'Product % is reserved in a held sale. Resume or cancel that held sale first', p.imei;end if;
  standard:=p.selling_price;label:=(select brand||' '||model from models where id=p.model_id);
elsif kind='accessory' then
  select * into a from accessories where id=(item->>'id')::uuid;
  if not found then raise exception 'Accessory not found';end if;
  if a.shop_id<>_shop then raise exception '% is stock of another shop, not %', a.name, sh.name;end if;
  if not a.active then raise exception '% is inactive', a.name;end if;
  if qty>a.quantity then raise exception 'Only % of % left in stock', a.quantity, a.name;end if;
  standard:=a.selling_price;label:=a.name;
elsif kind='custom' then
  if not coalesce(cfg.custom_enabled,true) then raise exception 'Custom items are turned off for this shop';end if;
  label:=btrim(item->>'name');if coalesce(length(label),0) not between 1 and 100 then raise exception 'Enter a name for the custom item';end if;standard:=price;
else raise exception 'Invalid item type in the cart';end if;
if not privileged and price<standard then raise exception 'Staff cannot lower the price of % (shop price ¥%). Use the discount button.', label, standard;end if;
base:=price::bigint*qty;if ld<0 or ld>base then raise exception 'Discount on % is more than its price', label;end if;gross:=gross+base;line_total:=line_total+base-ld;
snaps:=snaps||jsonb_build_array(jsonb_build_object('kind',kind,'product_id',case when kind='phone' then p.id else null end,'accessory_id',case when kind='accessory' then a.id else null end,'model',label,'imei',case when kind='phone' then p.imei else '' end,'storage',case when kind='phone' then p.storage else '' end,'color',case when kind='phone' then p.color else '' end,'quantity',qty,'unit_price',price,'discount',ld,'price',base-ld));end loop;
if _discount is null or _discount<0 or _discount>line_total then raise exception 'Order discount is more than the order total';end if;
if not privileged and gross-line_total+_discount>floor(gross*coalesce(cfg.staff_discount_percent,0)/100) then raise exception 'Discount is above the staff limit (% percent). Ask the owner or a manager', coalesce(cfg.staff_discount_percent,0);end if;
goods_total:=line_total-_discount;
-- credit card / PayPay 5% fee (owner 2026-12-18): each Card/PayPay payment that carries "fee" includes it;
-- fee = amount - round(amount/1.05). Payments without "fee" (older app pages) pay no fee.
if jsonb_typeof(_payments)='array' then
  for pay in select value from jsonb_array_elements(_payments) loop
    if pay ? 'fee' then
      if coalesce(pay->>'method','') not in ('Card','PayPay') then raise exception 'Only credit card and PayPay payments have the 5%% fee';end if;
      pf:=(pay->>'fee')::bigint;
      if pf is distinct from (pay->>'amount')::bigint-round((pay->>'amount')::bigint*100.0/105)::bigint then raise exception 'The 5%% card/PayPay fee does not match. Refresh the page and try again';end if;
      card_fee:=card_fee+pf;
    end if;
  end loop;
end if;
total:=goods_total+fee+card_fee;
if fee>0 then
  snaps:=snaps||jsonb_build_array(jsonb_build_object('kind','custom','shipping',true,'product_id',null,'accessory_id',null,'model',case when is_cod then 'Shipping fee (COD)' else 'Shipping fee' end,'imei','','storage','','color','','quantity',1,'unit_price',fee,'discount',0,'price',fee));
end if;
if card_fee>0 then
  snaps:=snaps||jsonb_build_array(jsonb_build_object('kind','custom','card_fee',true,'product_id',null,'accessory_id',null,'model','Credit card / PayPay fee (5%)','imei','','storage','','color','','quantity',1,'unit_price',card_fee,'discount',0,'price',card_fee));
end if;
if total>2147483647 or gross+fee+card_fee>2147483647 then raise exception 'Order total is too large';end if;
if jsonb_typeof(_payments) is distinct from 'array' or jsonb_array_length(_payments) not between 1 and 5 then raise exception 'Select at least one payment method';end if;
if (select count(distinct x->>'method') from jsonb_array_elements(_payments) x)<>jsonb_array_length(_payments) then raise exception 'The same payment method was added twice';end if;
for pay in select value from jsonb_array_elements(_payments) loop method:=pay->>'method';price:=(pay->>'amount')::int;
  if method not in ('Cash','Card','PayPay','Bank','COD') or method is null or price is null or price<0 then raise exception 'Invalid payment method or amount';end if;
  if method='COD' and not is_cod then raise exception 'COD payment is only for online cash-on-delivery sales';end if;
  paid:=paid+price;if method='Cash' then cash:=cash+price;else noncash:=noncash+price;end if;end loop;
if noncash>total then raise exception 'Card/PayPay/Bank/COD total (¥%) is more than the sale total (¥%). Only cash can be more than the total', noncash, total;end if;
if paid<total then raise exception 'Payment is short by ¥%', total-paid;end if;
if paid-total>cash then raise exception 'Change can only be given from cash';end if;
if paid>2147483647 then raise exception 'Payment amount is too large';end if;
insert into receipts(shop_id,sold_by,staff_code,staff_name,customer_id,customer_name,customer_phone,payment,payment_breakdown,subtotal,discount,total,paid,change_due,tax,shop_snapshot,items,checkout_key,channel,platform,cod,shipping_fee)
values(_shop,auth.uid(),staff.staff_code,staff.name,_customer,left(coalesce(_customer_name,''),100),left(coalesce(_customer_phone,''),50),_payments->0->>'method',_payments,gross+fee+card_fee,gross-goods_total,total,paid,paid-total,floor(total*10.0/110),to_jsonb(sh),snaps,_key,ch,plat,is_cod,fee) returning * into r;
for item in select value from jsonb_array_elements(snaps) loop
if coalesce((item->>'shipping')::boolean,false) or coalesce((item->>'card_fee')::boolean,false) then
  insert into pos_sale_lines(receipt_id,shop_id,accessory_id,kind,name,quantity,item_price,sale_price,created_at) values(r.id,_shop,null,'custom',item->>'model',1,(item->>'price')::int,(item->>'price')::int,r.created_at);
  continue;
end if;
base:=(item->>'price')::bigint;before_net:=case when line_total=0 then 0 else floor(cum::numeric*goods_total/line_total)::bigint end;cum:=cum+base;net:=case when line_total=0 then 0 else floor(cum::numeric*goods_total/line_total)::bigint-before_net end;
if item->>'kind'='phone' then insert into sales(receipt_no,receipt_id,product_id,item_price,sale_price,customer_name,payment,shop_id,sold_by,staff_code,created_at) values(r.receipt_no,r.id,(item->>'product_id')::uuid,(item->>'unit_price')::int,net,r.customer_name,r.payment,_shop,auth.uid(),staff.staff_code,r.created_at);update products set status='sold' where id=(item->>'product_id')::uuid;
else insert into pos_sale_lines(receipt_id,shop_id,accessory_id,kind,name,quantity,item_price,sale_price,created_at) values(r.id,_shop,nullif(item->>'accessory_id','')::uuid,item->>'kind',item->>'model',(item->>'quantity')::int,(item->>'unit_price')::int,net,r.created_at);if item->>'kind'='accessory' then update accessories set quantity=quantity-(item->>'quantity')::int where id=(item->>'accessory_id')::uuid;end if;end if;end loop;
if ch='online' then
  insert into shipments(receipt_id,shop_id,platform,carrier,tracking_number,status,recipient_name,recipient_phone,postal_code,address,cod,cod_amount,shipped_at,created_by)
  values(r.id,_shop,plat,carr,trk,case when trk is null then 'preparing' else 'shipped' end,
    left(coalesce(nullif(btrim(_shipping->>'recipient_name'),''),r.customer_name,''),100),
    left(coalesce(nullif(btrim(_shipping->>'recipient_phone'),''),r.customer_phone,''),50),
    left(nullif(btrim(coalesce(_shipping->>'postal_code','')),''),10),
    left(nullif(btrim(coalesce(_shipping->>'address','')),''),300),
    is_cod,case when is_cod then total else 0 end,case when trk is null then null else now() end,auth.uid());
end if;
return r;end $function$;
