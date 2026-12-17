-- Staff work in more than one shop + attendance "one shop per day" (2026-12-17)
--
-- 1. Shop switching
--    profiles.shop_id      = home shop (set by the owner, unchanged meaning)
--    staff_shops           = extra shops the owner allows (already existed)
--    profiles.active_shop_id = the shop the person is working in NOW (they switch it themselves)
--    my_shop_id() now returns active_shop_id when it is one of their allowed shops, else the home shop.
--    Every existing policy / trigger / RPC that uses my_shop_id() therefore follows the switch
--    (sales, stock, receipts, transfers, shipments …) with no other change.
--    set_active_shop(_shop)        staff/manager switch (only to allowed shops; not away from the shop
--                                  they are clocked in at today). Logged by the audit_profiles trigger.
--    set_staff_shops(_staff, _shops) owner ticks the shops a person works at (home shop always included).
--
-- 2. Attendance (owner rule): one shop per day.
--    Clock-in: the first clock-in of the JST day decides the shop (nearest allowed shop, inside its area).
--              Later clock-ins that day must be at that same shop.
--    Clock-out: only inside the area of the shop they clocked in at.
--    Clock-in also switches the app to that shop.

alter table public.profiles add column if not exists active_shop_id uuid references public.shops(id) on delete set null;

-- allowed shops of a person: home + staff_shops
create or replace function public.staff_allowed_shop(_staff uuid, _shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select _shop is not null and (
    exists (select 1 from profiles where id = _staff and shop_id = _shop)
    or exists (select 1 from staff_shops where staff_id = _staff and shop_id = _shop))
$$;

create or replace function public.my_shop_id() returns uuid
language sql stable security definer set search_path = public as $$
  select case when p.active_shop_id is not null and public.staff_allowed_shop(p.id, p.active_shop_id)
              then p.active_shop_id else p.shop_id end
  from public.profiles p where p.id = auth.uid()
$$;

-- shop of today's (JST) first clock-in, if any
create or replace function public.attendance_today_shop(_staff uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select e.shop_id from attendance_events e
  where e.staff_id = _staff and e.kind = 'clock_in'
    and (e.at at time zone 'Asia/Tokyo')::date = (now() at time zone 'Asia/Tokyo')::date
  order by e.at limit 1
$$;

create or replace function public.set_active_shop(_shop uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); st record; cur uuid;
begin
  if uid is null or not (has_role(uid, 'staff') or has_role(uid, 'manager') or has_role(uid, 'owner')) then raise exception 'Not allowed'; end if;
  if not staff_allowed_shop(uid, _shop) then raise exception 'You are not assigned to this shop. Ask the owner.'; end if;
  select * into st from attendance_state(uid);
  cur := attendance_today_shop(uid);
  if st.state <> 'off' and cur is not null and cur <> _shop then
    raise exception 'You are clocked in at % today. Clock out there before switching shop.', (select name from shops where id = cur);
  end if;
  update profiles set active_shop_id = _shop where id = uid and active_shop_id is distinct from _shop;
  return _shop;
end $$;

create or replace function public.set_staff_shops(_staff uuid, _shops uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare home uuid; old uuid[]; want uuid[];
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can assign shops'; end if;
  select shop_id into home from profiles where id = _staff;
  if not found then raise exception 'Account not found'; end if;
  if exists (select 1 from unnest(coalesce(_shops, '{}')) s where not exists (select 1 from shops where id = s)) then raise exception 'Unknown shop'; end if;
  select coalesce(array_agg(shop_id order by shop_id), '{}') into old from staff_shops where staff_id = _staff;
  select coalesce(array_agg(distinct s order by s), '{}') into want
    from unnest(coalesce(_shops, '{}') || case when home is null then '{}'::uuid[] else array[home] end) s;
  delete from staff_shops where staff_id = _staff and not (shop_id = any(want));
  insert into staff_shops (staff_id, shop_id) select _staff, s from unnest(want) s
    where not exists (select 1 from staff_shops where staff_id = _staff and shop_id = s);
  -- switched to a shop they no longer have → back to home shop
  update profiles set active_shop_id = null where id = _staff and active_shop_id is not null and not (active_shop_id = any(want));
  if old is distinct from want then
    perform log_app_event('staff_shops_changed', 'profiles', _staff::text,
      jsonb_build_object('old_shops', to_jsonb(old), 'new_shops', to_jsonb(want)));
  end if;
end $$;

-- staff_shops is changed only through set_staff_shops
revoke insert, update, delete on public.staff_shops from anon, authenticated;

create or replace function public.attendance_punch(_kind text, _lat double precision, _lng double precision, _accuracy real, _credential_id text, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  s record; sh record; e attendance_events;
  allow integer; day_shop uuid; shift_shop uuid;
begin
  if uid is null or not (has_role(uid, 'owner') or has_role(uid, 'manager') or has_role(uid, 'staff')) then raise exception 'Not allowed'; end if;
  if exists (select 1 from profiles where id = uid and disabled) then raise exception 'This account is disabled'; end if;
  if _kind not in ('clock_in', 'out_start', 'out_end', 'clock_out') then raise exception 'Unknown action'; end if;
  if not exists (select 1 from attendance_devices where staff_id = uid and credential_id = _credential_id) then
    raise exception 'Fingerprint check failed. Set up fingerprint on this phone first.';
  end if;
  if _lat is null or _lng is null then raise exception 'Turn on location (GPS) and allow it for this site'; end if;
  if coalesce(_accuracy, 9999) > 500 then raise exception 'GPS signal is weak (±% m). Go near a window or outside and try again.', round(coalesce(_accuracy, 9999)); end if;

  select * into s from attendance_state(uid);
  if _kind = 'clock_in' and s.state <> 'off' then raise exception 'You are already clocked in'; end if;
  if _kind = 'out_start' and s.state <> 'in' then raise exception 'Clock in first'; end if;
  if _kind = 'out_end' and s.state <> 'out' then raise exception 'You are not out'; end if;
  if _kind = 'clock_out' and s.state = 'off' then raise exception 'You are not clocked in'; end if;
  if _kind = 'out_start' and length(btrim(coalesce(_reason, ''))) = 0 then raise exception 'Choose why you are going out'; end if;

  day_shop := attendance_today_shop(uid);
  if _kind = 'clock_out' then
    -- the shop of the open shift (its clock-in)
    select x.shop_id into shift_shop from attendance_events x
      where x.staff_id = uid and x.kind = 'clock_in' and x.at <= now() order by x.at desc limit 1;
  end if;

  if _kind = 'clock_in' and day_shop is not null then
    -- one shop per day: the same shop as this morning
    select x.id, x.name, x.geofence_m, att_distance(_lat, _lng, x.lat, x.lng) as dist into sh from shops x where x.id = day_shop;
  elsif _kind = 'clock_out' and shift_shop is not null then
    select x.id, x.name, x.geofence_m, att_distance(_lat, _lng, x.lat, x.lng) as dist into sh from shops x where x.id = shift_shop;
  else
    -- nearest shop this person works at
    select x.id, x.name, x.geofence_m, att_distance(_lat, _lng, x.lat, x.lng) as dist into sh
    from shops x
    where x.lat is not null and works_at_shop(x.id)
    order by att_distance(_lat, _lng, x.lat, x.lng) limit 1;
  end if;
  if sh.id is null or sh.dist is null then raise exception 'The owner has not set the shop location yet (Shops page → Set shop location)'; end if;
  allow := sh.geofence_m + least(coalesce(_accuracy, 0), 100)::integer;

  if _kind = 'clock_in' and sh.dist > allow then
    if day_shop is not null then
      raise exception 'Today you work at %. One shop per day — clock in there (you are % m away).', sh.name, sh.dist;
    end if;
    raise exception 'You are % m from the nearest shop. Clock in inside the shop.', sh.dist;
  end if;
  if _kind = 'clock_out' and sh.dist > allow then
    raise exception 'Clock out at % — the shop where you clocked in (you are % m away).', sh.name, sh.dist;
  end if;

  if _kind = 'clock_out' and s.state = 'out' then
    -- finishing the day while out: close the trip first
    insert into attendance_events (staff_id, shop_id, kind, at, lat, lng, accuracy, distance_m, in_fence, verified)
    values (uid, sh.id, 'out_end', now() - interval '1 millisecond', _lat, _lng, _accuracy, sh.dist, sh.dist <= allow, true);
  end if;

  insert into attendance_events (staff_id, shop_id, kind, reason, lat, lng, accuracy, distance_m, in_fence, verified)
  values (uid, sh.id, _kind, left(btrim(coalesce(_reason, '')), 100), _lat, _lng, _accuracy, sh.dist, sh.dist <= allow, true)
  returning * into e;
  if _kind = 'out_start' then
    insert into attendance_points (staff_id, trip_id, lat, lng, accuracy) values (uid, e.id, _lat, _lng, _accuracy);
  end if;
  -- clocking in switches the app to that shop (owner keeps the header picker)
  if _kind = 'clock_in' and not has_role(uid, 'owner') then
    update profiles set active_shop_id = sh.id where id = uid and active_shop_id is distinct from sh.id;
  end if;
  return my_attendance() || jsonb_build_object('day_shop_id', coalesce(day_shop, case when _kind = 'clock_in' then sh.id end));
end $$;

-- my_attendance also says which shop today belongs to
create or replace function public.my_attendance() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s record;
begin
  if auth.uid() is null then raise exception 'Not allowed'; end if;
  select * into s from attendance_state(auth.uid());
  return jsonb_build_object(
    'state', s.state, 'since', s.since, 'shop_id', s.shop_id, 'trip_id', s.trip_id,
    'day_shop_id', attendance_today_shop(auth.uid()),
    'devices', (select coalesce(jsonb_agg(credential_id), '[]'::jsonb) from attendance_devices where staff_id = auth.uid()),
    'today', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'at', at, 'reason', reason, 'shop_id', shop_id, 'in_fence', in_fence, 'distance_m', distance_m, 'manual', manual) order by at), '[]'::jsonb)
              from attendance_events where staff_id = auth.uid() and (at at time zone 'Asia/Tokyo')::date = (now() at time zone 'Asia/Tokyo')::date));
end $$;

do $$ declare f text; begin
  foreach f in array array['public.staff_allowed_shop(uuid,uuid)', 'public.attendance_today_shop(uuid)',
    'public.set_active_shop(uuid)', 'public.set_staff_shops(uuid,uuid[])'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
