-- Round 4: duplicate and repeat requests, malformed items. Apply after 20261228_round3_security.sql. NOT applied to any project yet.
--  1. The same customer sending the same request twice (double tap, two tabs, a retry after a slow network) used to create two
--     live broadcasts: pharmacies were asked twice and two could hold the same medicines. Now one live request per customer per
--     exact item list; the second insert is refused (the app then resumes the first one).
--  2. A customer can have at most 3 live broadcasts at once.
--  3. Items are cleaned on the server: duplicate rows of one medicine are merged (quantity capped at 20), quantities must be
--     whole numbers from 1 to 20, an empty request is refused, a prescription-only item without a photo is refused, and the
--     total is worked out from the items instead of being trusted from the browser.

alter table mediship_requests add column if not exists items_key text;

create or replace function mediship_normalise_items(p_items jsonb) returns jsonb language plpgsql immutable as $$
declare e jsonb; result jsonb := '[]'::jsonb; i int; hit int; q numeric; m numeric; iid text;
begin
  for e in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(e) is distinct from 'object' then raise exception 'each item must be an object'; end if;
    iid := e->>'id';
    if iid is null or length(btrim(iid)) = 0 or length(iid) > 80 then raise exception 'each item needs an id'; end if;
    if jsonb_typeof(e->'qty') is distinct from 'number' then raise exception 'quantity of % must be a number', left(iid, 40); end if;
    q := (e->>'qty')::numeric;
    if q <> trunc(q) or q < 1 or q > 20 then raise exception 'quantity of % must be a whole number from 1 to 20', left(iid, 40); end if;
    m := case when jsonb_typeof(e->'mrp') = 'number' then least(greatest((e->>'mrp')::numeric, 0), 100000) else 0 end;
    e := jsonb_set(jsonb_set(e, '{mrp}', to_jsonb(m)), '{name}', to_jsonb(left(coalesce(nullif(btrim(e->>'name'), ''), iid), 80)));
    hit := null;
    for i in 0 .. jsonb_array_length(result) - 1 loop
      -- the same medicine is the same id, or the same name once case and spacing are ignored (typed-in vs catalogue row)
      if result->i->>'id' = iid or lower(regexp_replace(btrim(result->i->>'name'), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(e->>'name'), '\s+', ' ', 'g')) then hit := i; exit; end if;
    end loop;
    if hit is null then
      result := result || jsonb_build_array(e);
    else
      q := least(20, (result->hit->>'qty')::int + q::int);
      if (result->hit->>'custom') = 'true' and coalesce(e->>'custom', 'false') <> 'true' then
        -- keep the catalogue row over a typed-in one
        result := jsonb_set(result, array[hit::text], e);
      end if;
      result := jsonb_set(result, array[hit::text, 'qty'], to_jsonb(q::int));
      if (e->>'rx') = 'true' or (result->hit->>'rx') = 'true' then result := jsonb_set(result, array[hit::text, 'rx'], 'true'::jsonb); end if;
    end if;
  end loop;
  return result;
end $$;

-- how many live broadcasts this customer has (the caller cannot read other people's rows, but must be counted against its own)
-- (only answers for the caller's own account, so it cannot be used to probe other people)
create or replace function mediship_open_count(p_ref text) returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from mediship_requests where customer_ref = p_ref and status = 'open' and p_ref = auth.uid()::text
$$;

create or replace function mediship_rx_uploaded(p_path text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from storage.objects where bucket_id = 'rx-images' and name = p_path)
$$;

create or replace function mediship_requests_guard() returns trigger language plpgsql as $$
begin
  if current_user in ('anon', 'authenticated') then
    if jsonb_typeof(new.items) is distinct from 'array' or jsonb_array_length(new.items) > 50 or pg_column_size(new.items) > 40000 then
      raise exception 'items must be a list of at most 50 entries';
    end if;
    if jsonb_array_length(new.items) = 0 then raise exception 'the request has no medicines in it'; end if;
    new.items := mediship_normalise_items(new.items);
    new.total := coalesce((select round(sum((e->>'mrp')::numeric * (e->>'qty')::int)) from jsonb_array_elements(new.items) e), 0);
    if new.rx_image like 'storage:%' and not mediship_flag('demo_open_access') and not mediship_rx_uploaded(substr(new.rx_image, 9)) then
      raise exception 'the prescription photo was not uploaded; try attaching it again';
    end if;
    if new.rx_image is null and exists (select 1 from jsonb_array_elements(new.items) e where e->>'rx' = 'true') then
      raise exception 'a prescription photo is needed for the prescription-only medicines in this request';
    end if;
    if new.customer_ref is not null then perform pg_advisory_xact_lock(hashtext('mediship_open:' || new.customer_ref)); end if;   -- two simultaneous sends from one account are checked one after the other
    if new.customer_ref is not null and mediship_open_count(new.customer_ref) >= 3 then
      raise exception 'you already have 3 requests waiting for pharmacies; cancel one or wait for it to finish';
    end if;
    new.created_at := now();
    new.broadcast_ends_at := least(greatest(new.broadcast_ends_at, now()), now() + interval '5 minutes');
    new.pharmacy_id := null; new.pharmacy_distance_km := null; new.hold_min := null; new.pay_by_at := null; new.pickup_until := null;
    new.fulfilment := 'pickup'; new.delivery_fee := 0; new.delivery_partner := null;
    new.rating := null; new.remarks := null; new.responded_count := 0; new.needs_refund := false;
    new.has_rx := coalesce(new.has_rx, false) or new.rx_image is not null;
  end if;
  if new.items_key is null and jsonb_typeof(new.items) = 'array' then
    new.items_key := md5((select coalesce(string_agg((e->>'id') || ':' || (e->>'qty'), ',' order by e->>'id'), '') from jsonb_array_elements(new.items) e));
  end if;
  return new;
end $$;
drop trigger if exists mediship_requests_guard on mediship_requests;
create trigger mediship_requests_guard before insert on mediship_requests for each row execute function mediship_requests_guard();

-- requests that were already open when this migration runs get their key too, or the index below would let a matching new one through
update mediship_requests set items_key = md5((select coalesce(string_agg((e->>'id') || ':' || (e->>'qty'), ',' order by e->>'id'), '') from jsonb_array_elements(items) e))
 where items_key is null and jsonb_typeof(items) = 'array';

-- one live request per customer per exact item list
create unique index if not exists mediship_requests_open_dup_uq on mediship_requests (customer_ref, items_key) where status = 'open' and customer_ref is not null;

-- 4. Choosing a pharmacy twice. When the order was already held, the old function fell through and returned the existing row,
--    so a second tap on a *different* pharmacy looked like success while the order stayed with the first one. Now: tapping the
--    same pharmacy again returns the held order (a double tap is harmless); a different pharmacy gets nothing back.
create or replace function mediship_choose_offer(p_id text, p_offer uuid, p_fulfilment text) returns mediship_requests
language plpgsql security definer set search_path = public as $$
declare r mediship_requests; o mediship_offers; want_delivery boolean;
begin
  if not mediship_owns(p_id) then return null; end if;
  select * into o from mediship_offers where id = p_offer and request_id = p_id;
  if o.id is null then return null; end if;
  if not mediship_flag('demo_pharmacies') and not exists (
       select 1 from mediship_pharmacies p where p.id = o.pharmacy_id and p.status = 'approved' and p.licence_valid_until >= current_date) then
    return null;
  end if;
  select * into r from mediship_requests where id = p_id for update;
  want_delivery := p_fulfilment = 'delivery' and mediship_delivery_allowed(r);
  update mediship_requests
     set status = 'held', pharmacy = o.pharmacy, pharmacy_distance_km = o.distance_km, hold_min = o.hold_min,
         pay_by_at = now() + interval '5 minutes', pharmacy_id = o.pharmacy_id,
         fulfilment = case when want_delivery then 'delivery' else 'pickup' end,
         delivery_fee = case when want_delivery then mediship_num('delivery_fee_inr', 40) else 0 end
   where id = p_id and status = 'open' and now() <= created_at + interval '10 minutes' returning * into r;
  if found then return r; end if;
  select * into r from mediship_requests where id = p_id and status = 'held' and pharmacy = o.pharmacy and pharmacy_id is not distinct from o.pharmacy_id;
  if r.id is null then return null; end if;
  return r;
end $$;
