-- Campaign source tracking for sales ("How did the customer find us?")
--
-- 1. sale_sources: list of sources, managed by the owner (add / rename / reorder / deactivate; never deleted)
-- 2. sales + receipts get source_code, source_note, campaign, trade_in_product_id
--    (receipts too, so receipts without a phone — accessories, repairs — are counted as well)
-- 3. complete_pos_sale_tracked(): same arguments as complete_pos_sale + _source; calls complete_pos_sale and
--    writes the source in the same transaction. complete_pos_sale itself is unchanged.
-- Audit: sales and receipts already have the generic audit_row() trigger (whole row to audit_log),
-- so the new columns are logged like every other sale field. No trigger change is needed.

-- ============ 1. sale_sources ============
create table if not exists public.sale_sources (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9_]{1,40}$'),
  label_en text not null check (length(btrim(label_en)) between 1 and 80),
  label_ja text not null check (length(btrim(label_ja)) between 1 and 80),
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.sale_sources (code, label_en, label_ja, sort_order) values
  ('instagram',     'Instagram',                          'Instagram',                       10),
  ('tiktok',        'TikTok',                             'TikTok',                          20),
  ('x',             'X (Twitter)',                        'X (Twitter)',                     30),
  ('google_search', 'Google Search',                      'Google検索',                      40),
  ('google_ads',    'Google Ads',                         'Google広告',                      50),
  ('line',          'LINE',                               'LINE',                            60),
  ('website',       'Website',                            'ウェブサイト',                    70),
  ('upgrade18',     'iPhone 18 trade-in campaign page',   'iPhone 18 下取りキャンペーンページ', 80),
  ('walk_in',       'Walk-in (passing by)',               '通りがかり',                      90),
  ('referral',      'Referral',                           '紹介',                            100),
  ('repeat',        'Repeat customer',                    'リピーター',                      110),
  ('other',         'Other',                              'その他',                          120)
on conflict (code) do nothing;

alter table public.sale_sources enable row level security;
revoke all on public.sale_sources from anon;
revoke delete, truncate on public.sale_sources from authenticated;
grant select, insert, update on public.sale_sources to authenticated;
grant all on public.sale_sources to service_role;

-- everyone signed in reads the active sources; the owner also sees inactive ones (Sources page, old sales)
drop policy if exists "read sale sources" on public.sale_sources;
create policy "read sale sources" on public.sale_sources for select to authenticated
  using (active or public.has_role(auth.uid(), 'owner'));
-- the owner adds and edits through the functions below (no delete policy: sources are never deleted)
drop policy if exists "owner inserts sale sources" on public.sale_sources;
create policy "owner inserts sale sources" on public.sale_sources for insert to authenticated
  with check (public.has_role(auth.uid(), 'owner'));
drop policy if exists "owner updates sale sources" on public.sale_sources;
create policy "owner updates sale sources" on public.sale_sources for update to authenticated
  using (public.has_role(auth.uid(), 'owner')) with check (public.has_role(auth.uid(), 'owner'));

drop trigger if exists audit_sale_sources on public.sale_sources;
create trigger audit_sale_sources after insert or update on public.sale_sources
  for each row execute function public.audit_row();

-- ============ 2. new columns on sales and receipts ============
alter table public.sales
  add column if not exists source_code text references public.sale_sources(code) on update cascade,
  add column if not exists source_note text check (source_note is null or length(source_note) <= 200),
  add column if not exists campaign text check (campaign is null or campaign ~ '^[a-z0-9_]{1,40}$'),
  add column if not exists trade_in_product_id uuid references public.products(id);

alter table public.receipts
  add column if not exists source_code text references public.sale_sources(code) on update cascade,
  add column if not exists source_note text check (source_note is null or length(source_note) <= 200),
  add column if not exists campaign text check (campaign is null or campaign ~ '^[a-z0-9_]{1,40}$'),
  add column if not exists trade_in_product_id uuid references public.products(id);

create index if not exists sales_source_code_idx on public.sales (source_code);
create index if not exists sales_campaign_idx on public.sales (campaign) where campaign is not null;
create index if not exists receipts_source_code_idx on public.receipts (source_code);
create index if not exists receipts_campaign_idx on public.receipts (campaign) where campaign is not null;
-- sales / receipts RLS is unchanged: the new columns follow the existing "own shop or owner" read rules,
-- and they are written only by the security-definer checkout below (users have no direct insert/update).

-- ============ 3. owner functions for the Sources page ============
create or replace function public.save_sale_source(_id uuid, _code text, _label_en text, _label_ja text, _active boolean, _sort_order integer)
returns public.sale_sources language plpgsql security definer set search_path = public as $$
declare s public.sale_sources; c text := lower(btrim(coalesce(_code, '')));
begin
  if not public.has_role(auth.uid(), 'owner') then raise exception 'Only the owner can change sale sources'; end if;
  if length(btrim(coalesce(_label_en, ''))) not between 1 and 80 or length(btrim(coalesce(_label_ja, ''))) not between 1 and 80 then
    raise exception 'Enter the English and Japanese names (up to 80 characters)';
  end if;
  if _id is null then
    if c !~ '^[a-z0-9_]{1,40}$' then raise exception 'Code: lowercase letters, numbers and _ only (e.g. youtube)'; end if;
    if exists (select 1 from sale_sources where code = c) then raise exception 'The code % is already used', c; end if;
    insert into sale_sources (code, label_en, label_ja, active, sort_order)
    values (c, btrim(_label_en), btrim(_label_ja), coalesce(_active, true),
            coalesce(_sort_order, (select coalesce(max(sort_order), 0) + 10 from sale_sources)))
    returning * into s;
  else
    -- the code stays fixed once created (it is stored on sales)
    update sale_sources set label_en = btrim(_label_en), label_ja = btrim(_label_ja),
      active = coalesce(_active, active), sort_order = coalesce(_sort_order, sort_order), updated_at = now()
    where id = _id returning * into s;
    if not found then raise exception 'Source not found'; end if;
  end if;
  return s;
end $$;

-- _ids in the new order; sort_order becomes 10, 20, 30, ...
create or replace function public.reorder_sale_sources(_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role(auth.uid(), 'owner') then raise exception 'Only the owner can change sale sources'; end if;
  update sale_sources s set sort_order = o.n * 10, updated_at = now()
  from unnest(_ids) with ordinality as o(id, n) where s.id = o.id and s.sort_order is distinct from o.n * 10;
end $$;

-- ============ 4. checkout with a source ============
-- _source: {"code": "instagram", "note": "", "campaign": "upgrade18" | null, "trade_in_product_id": uuid | null}
create or replace function public.complete_pos_sale_tracked(_shop uuid, _staff_code text, _items jsonb, _discount integer, _payments jsonb,
  _customer uuid, _customer_name text, _customer_phone text, _key uuid, _channel text default 'in_store', _shipping jsonb default null,
  _source jsonb default null)
returns public.receipts language plpgsql security definer set search_path = public as $$
declare r public.receipts; src public.sale_sources; v_code text; v_note text; v_camp text; v_trade uuid; tp public.products;
begin
  if _source is null or jsonb_typeof(_source) <> 'object' then raise exception 'Pick how the customer found us'; end if;
  v_code := lower(btrim(coalesce(_source->>'code', '')));
  select * into src from sale_sources where code = v_code;
  if not found or not src.active then raise exception 'Pick how the customer found us'; end if;
  v_note := nullif(btrim(coalesce(_source->>'note', '')), '');
  if v_code = 'other' and v_note is null then raise exception 'Enter the details for "Other"'; end if;
  if length(coalesce(v_note, '')) > 200 then raise exception 'Details: up to 200 characters'; end if;
  v_camp := nullif(lower(btrim(coalesce(_source->>'campaign', ''))), '');
  if v_camp is not null and v_camp <> 'upgrade18' then raise exception 'Unknown campaign %', v_camp; end if;
  v_trade := nullif(_source->>'trade_in_product_id', '')::uuid;
  if v_camp = 'upgrade18' and v_trade is null then raise exception 'Scan the trade-in phone for the iPhone 18 campaign'; end if;
  if v_camp is null and v_trade is not null then raise exception 'A trade-in phone is only for the iPhone 18 campaign'; end if;
  if v_trade is not null then
    select * into tp from products where id = v_trade;
    if not found then raise exception '先に下取り端末を登録してください (trade-in phone not found)'; end if;
    if exists (select 1 from jsonb_array_elements(_items) x where x->>'kind' = 'phone' and (x->>'id') = v_trade::text) then
      raise exception 'The trade-in phone cannot be the phone being sold';
    end if;
  end if;

  r := public.complete_pos_sale(_shop, _staff_code, _items, _discount, _payments, _customer, _customer_name, _customer_phone, _key, _channel, _shipping);

  update receipts set source_code = v_code, source_note = v_note, campaign = v_camp, trade_in_product_id = v_trade
  where id = r.id and (source_code, source_note, campaign, trade_in_product_id) is distinct from (v_code, v_note, v_camp, v_trade);
  update sales set source_code = v_code, source_note = v_note, campaign = v_camp, trade_in_product_id = v_trade
  where receipt_id = r.id and (source_code, source_note, campaign, trade_in_product_id) is distinct from (v_code, v_note, v_camp, v_trade);
  select * into r from receipts where id = r.id;
  return r;
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'public.save_sale_source(uuid,text,text,text,boolean,integer)',
    'public.reorder_sale_sources(uuid[])',
    'public.complete_pos_sale_tracked(uuid,text,jsonb,integer,jsonb,uuid,text,text,uuid,text,jsonb,jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
