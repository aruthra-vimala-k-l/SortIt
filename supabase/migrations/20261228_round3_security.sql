-- Round 3 security review fixes. Apply after 20261227_real_payments_pharmacies_delivery.sql. NOT applied to any project yet.
--  1. A customer's insert could set any column (pharmacy_id, created_at, broadcast window, fee, rating ...): a trigger now pins them.
--  2. Rx-flagged / asked-by-name items could go to delivery if has_rx was sent as false: delivery eligibility is derived from the items.
--  3. Switching pickup -> delivery after a payment link existed let the order be paid with the smaller amount: the webhook now
--     compares with what the order costs right now.
--  4. A paid amount that did not match was marked failed but not flagged for refund.
--  5. Offers: hold time was unbounded; a customer could pick an offer from a pharmacy suspended in the meantime or after the window.
--  6. Two couriers could be booked for one order by racing calls: the context call now reserves the booking.
--  7. Chat flooding, payment-link spam; a pharmacy kept Rx-photo access after the order ended.

-- ---------------------------------------------------------------------------------------------
-- 1. Server-controlled columns on insert (browser roles only; the service role and migrations are untouched)
create or replace function mediship_requests_guard() returns trigger language plpgsql as $$
begin
  if current_user in ('anon', 'authenticated') then
    if jsonb_typeof(new.items) is distinct from 'array' or jsonb_array_length(new.items) > 50 or pg_column_size(new.items) > 40000 then
      raise exception 'items must be a list of at most 50 entries';
    end if;
    new.created_at := now();
    new.broadcast_ends_at := least(greatest(new.broadcast_ends_at, now()), now() + interval '5 minutes');
    new.pharmacy_id := null; new.pharmacy_distance_km := null; new.hold_min := null; new.pay_by_at := null; new.pickup_until := null;
    new.fulfilment := 'pickup'; new.delivery_fee := 0; new.delivery_partner := null;
    new.rating := null; new.remarks := null; new.responded_count := 0; new.needs_refund := false;
    new.has_rx := coalesce(new.has_rx, false) or new.rx_image is not null;
  end if;
  return new;
end $$;
drop trigger if exists mediship_requests_guard on mediship_requests;
create trigger mediship_requests_guard before insert on mediship_requests for each row execute function mediship_requests_guard();

-- 2. Delivery is for plain OTC orders only. Derived from the stored items, not from a flag the client sends.
create or replace function mediship_delivery_allowed(r mediship_requests) returns boolean language sql stable as $$
  select not coalesce(r.has_rx, false) and r.rx_image is null and not exists (
    select 1 from jsonb_array_elements(case when jsonb_typeof(r.items) = 'array' then r.items else '[]'::jsonb end) e
     where e->>'rx' = 'true' or e->>'custom' = 'true')
$$;

-- 5. Offers
create or replace function mediship_choose_offer(p_id text, p_offer uuid, p_fulfilment text) returns mediship_requests
language plpgsql security definer set search_path = public as $$
declare r mediship_requests; o mediship_offers; want_delivery boolean;
begin
  if not mediship_owns(p_id) then return null; end if;
  select * into o from mediship_offers where id = p_offer and request_id = p_id;
  if o.id is null then return null; end if;
  -- the offering pharmacy must still be live (suspension or a lapsed licence after it answered)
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
  return r;
end $$;

create or replace function mediship_set_fulfilment(p_id text, p_fulfilment text) returns mediship_requests
language plpgsql security definer set search_path = public as $$
declare r mediship_requests; ok boolean;
begin
  if not mediship_owns(p_id) then return null; end if;
  select * into r from mediship_requests where id = p_id for update;
  if r.id is null or r.status <> 'held' then return null; end if;
  ok := p_fulfilment = 'delivery' and mediship_delivery_allowed(r);
  update mediship_requests
     set fulfilment = case when ok then 'delivery' else 'pickup' end,
         delivery_fee = case when ok then mediship_num('delivery_fee_inr', 40) else 0 end
   where id = p_id and status = 'held' returning * into r;
  return r;
end $$;

create or replace function mediship_make_offer(p_id text, p_pharmacy text, p_hold_min integer) returns mediship_requests
language plpgsql security definer set search_path = public as $$
declare r mediship_requests; d numeric; nm text; ph mediship_pharmacies;
begin
  if p_hold_min is null or p_hold_min < 5 or p_hold_min > 240 then raise exception 'hold time must be between 5 and 240 minutes'; end if;
  if mediship_flag('demo_pharmacies') then
    nm := left(p_pharmacy, 60);
  else
    nm := mediship_my_pharmacy_name();
    if nm is null then raise exception 'pharmacy not approved' using errcode = '42501'; end if;
  end if;
  select * into r from mediship_requests where id = p_id and status = 'open' and now() < broadcast_ends_at;
  if r.id is null then return null; end if;
  if mediship_flag('demo_pharmacies') then
    select * into ph from mediship_pharmacies where name = nm and status = 'approved' limit 1;
  else
    select * into ph from mediship_pharmacies where id = mediship_my_pharmacy_id();
  end if;
  if not mediship_flag('demo_pharmacies') then
    if r.lat is null or ph.lat is null or mediship_km(r.lat, r.lng, ph.lat, ph.lng) > mediship_num('match_radius_km', 5) then return null; end if;
  end if;
  if r.lat is not null and ph.lat is not null then d := mediship_km(r.lat, r.lng, ph.lat, ph.lng);
  else d := round((0.4 + (abs(hashtext(nm)) % 21) / 10.0)::numeric, 1);
  end if;
  insert into mediship_offers (request_id, pharmacy, pharmacy_id, distance_km, hold_min) values (p_id, nm, ph.id, d, p_hold_min)
  on conflict (request_id, pharmacy) do update set hold_min = excluded.hold_min
   where mediship_offers.pharmacy_id is not distinct from excluded.pharmacy_id;
  update mediship_requests set responded_count = (select count(*) from mediship_offers where request_id = p_id)
   where id = p_id returning * into r;
  return r;
end $$;

-- 7. Chat limit, Rx access only while the order is live
create or replace function mediship_send_message(p_id text, p_sender text, p_body text) returns void
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if mediship_flag('demo_open_access') then who := case when p_sender = 'pharmacy' then 'pharmacy' else 'customer' end;
  elsif exists (select 1 from mediship_requests where id = p_id and customer_ref = auth.uid()::text) then who := 'customer';
  elsif mediship_pharmacy_has(p_id) then who := 'pharmacy';
  else raise exception 'not part of this order' using errcode = '42501'; end if;
  if (select count(*) from mediship_messages where request_id = p_id) >= 100 then raise exception 'message limit reached for this order'; end if;
  insert into mediship_messages (request_id, sender, body)
  select p_id, who, left(p_body, 500) where exists (select 1 from mediship_requests where id = p_id and status in ('held', 'paid', 'collected'));
end $$;

create or replace function mediship_can_read_rx(p_path text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from mediship_requests r where r.rx_image = 'storage:' || p_path and (
      r.customer_ref = auth.uid()::text
      or (r.status in ('held', 'paid') and mediship_pharmacy_has(r.id))
      or (r.status = 'open' and exists (
           select 1 from mediship_pharmacies p where p.user_id = auth.uid() and p.status = 'approved' and p.licence_valid_until >= current_date
             and p.lat is not null and r.lat is not null and mediship_km(r.lat, r.lng, p.lat, p.lng) <= mediship_num('match_radius_km', 5)))))
$$;

-- ---------------------------------------------------------------------------------------------
-- 3, 4, 7. Payments
alter table mediship_requests add column if not exists pay_quotes int not null default 0;
create or replace function mediship_payment_quote(p_request_id text, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r mediship_requests; amt int;
begin
  select * into r from mediship_requests where id = p_request_id and customer_ref = p_user::text;
  if r.id is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if r.status <> 'held' or r.pay_by_at is null or now() > r.pay_by_at then return jsonb_build_object('ok', false, 'reason', 'not_payable'); end if;
  if r.fulfilment = 'delivery' and not exists (select 1 from mediship_delivery_details where request_id = r.id) then
    return jsonb_build_object('ok', false, 'reason', 'delivery_details_missing');
  end if;
  -- reserve the attempt atomically before any link is issued (concurrent callers cannot all pass a read-only count)
  update mediship_requests set pay_quotes = pay_quotes + 1 where id = r.id and pay_quotes < 5;
  if not found then return jsonb_build_object('ok', false, 'reason', 'too_many_attempts'); end if;
  amt := (mediship_num('platform_fee_inr', 15) + r.delivery_fee) * 100;
  return jsonb_build_object('ok', true, 'amount_paise', amt, 'pay_by_at', r.pay_by_at, 'pharmacy', r.pharmacy);
end $$;

create or replace function mediship_pay_verified(p_provider text, p_ref text, p_payment_id text, p_amount_paise int, p_event_id text) returns text
language plpgsql security definer set search_path = public as $$
declare pay mediship_payments; r mediship_requests; expected int;
begin
  select * into pay from mediship_payments where provider = p_provider and provider_ref = p_ref for update;
  if pay.id is null then return 'unknown'; end if;
  if p_event_id is not null and p_event_id = any (pay.event_ids) then return 'duplicate'; end if;
  update mediship_payments set event_ids = array_append(event_ids, p_event_id) where id = pay.id and p_event_id is not null;
  if pay.status = 'paid' then return 'duplicate'; end if;
  select * into r from mediship_requests where id = pay.request_id for update;
  if p_amount_paise <> pay.amount_paise then
    -- money arrived for a different amount than the link we made: keep the order as it is and flag the money for refund
    update mediship_payments set status = 'refund_due', provider_payment_id = p_payment_id, paid_at = now() where id = pay.id;
    update mediship_requests set needs_refund = true where id = r.id;
    return 'amount_mismatch';
  end if;
  expected := (mediship_num('platform_fee_inr', 15) + r.delivery_fee) * 100;
  if r.status = 'held' and now() <= r.pay_by_at then
    if pay.amount_paise <> expected then
      -- the order changed (pickup <-> delivery) after this link was made: do not confirm an order that was not paid in full
      update mediship_payments set status = 'refund_due', provider_payment_id = p_payment_id, paid_at = now() where id = pay.id;
      update mediship_requests set needs_refund = true where id = r.id;
      return 'amount_changed';
    end if;
    update mediship_requests set status = 'paid', pickup_until = now() + make_interval(mins => coalesce(hold_min, 30)) where id = r.id;
    update mediship_payments set status = 'paid', provider_payment_id = p_payment_id, paid_at = now() where id = pay.id;
    return 'paid';
  end if;
  update mediship_payments set status = 'refund_due', provider_payment_id = p_payment_id, paid_at = now() where id = pay.id;
  update mediship_requests set needs_refund = true where id = r.id;
  return 'late';
end $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Courier booking: the context call reserves the booking, so a second caller is turned away before any partner call.
create or replace function mediship_delivery_context(p_request_id text, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r mediship_requests; ph mediship_pharmacies; dd mediship_delivery_details;
begin
  select * into ph from mediship_pharmacies where user_id = p_user and status = 'approved' and licence_valid_until >= current_date;
  if ph.id is null then return jsonb_build_object('ok', false, 'reason', 'pharmacy_not_approved'); end if;
  select * into r from mediship_requests where id = p_request_id and pharmacy_id = ph.id for update;
  if r.id is null then return jsonb_build_object('ok', false, 'reason', 'not_your_order'); end if;
  if r.status <> 'paid' or r.fulfilment <> 'delivery' then return jsonb_build_object('ok', false, 'reason', 'not_ready_for_delivery'); end if;
  if not mediship_delivery_allowed(r) then return jsonb_build_object('ok', false, 'reason', 'rx_pickup_only'); end if;
  if coalesce(btrim(ph.phone), '') = '' then return jsonb_build_object('ok', false, 'reason', 'pharmacy_phone_missing'); end if;
  if exists (select 1 from mediship_deliveries where request_id = r.id and (
       status not in ('failed', 'cancelled', 'pending') or (status = 'pending' and updated_at > now() - interval '2 minutes'))) then
    return jsonb_build_object('ok', false, 'reason', 'already_created');
  end if;
  select * into dd from mediship_delivery_details where request_id = r.id;
  if dd.request_id is null then return jsonb_build_object('ok', false, 'reason', 'delivery_details_missing'); end if;
  insert into mediship_deliveries (request_id, provider, status) values (r.id, 'pending', 'pending')
  on conflict (request_id) do update set provider = 'pending', provider_order_id = null, status = 'pending', error = null, updated_at = now();
  return jsonb_build_object('ok', true, 'request_id', r.id,
    'pickup', jsonb_build_object('name', ph.name, 'phone', ph.phone, 'address', ph.address || ', ' || ph.city || ' ' || ph.pincode, 'lat', ph.lat, 'lng', ph.lng),
    'drop', jsonb_build_object('name', dd.contact_name, 'phone', dd.contact_phone, 'address', dd.address, 'lat', dd.lat, 'lng', dd.lng));
end $$;

-- create or replace keeps the earlier grants (service role only); the new trigger function is not callable by anyone as a function.
revoke all on function mediship_requests_guard() from public, anon, authenticated;
