-- A live pharmacy whose drug licence has lapsed may send a renewal (back to 'pending'); a live, in-date or suspended one still may not edit itself.
drop policy if exists pharm_update_own on mediship_pharmacies;
create policy pharm_update_own on mediship_pharmacies for update to authenticated
  using (user_id = auth.uid() and (status in ('pending', 'rejected') or (status = 'approved' and licence_valid_until < current_date)))
  with check (user_id = auth.uid() and status = 'pending');
