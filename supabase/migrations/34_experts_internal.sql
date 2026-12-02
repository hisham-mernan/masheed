-- ============================================================
-- 34: the consultants list is internal to Masheed
-- Waqfs request a consultation (type, time, topic) and the Masheed team decides who
-- attends (16). The consultants and their working hours are now read by platform admins
-- only. A client still sees the name of the consultant assigned to its own booking.
-- Run on the Masheed project only.
-- ============================================================

drop policy if exists "experts read" on public.experts;
create policy "experts read" on public.experts for select using (public.is_platform_admin());

drop policy if exists "availability read" on public.expert_availability;
-- "availability admin" (14) already covers platform admins for every action

-- The consultant on each of the caller's own bookings
create or replace function public.my_booking_consultants()
returns table (booking_id uuid, name text)
language sql stable security definer set search_path = public as $$
  select b.id, e.name
  from public.bookings b join public.experts e on e.id = b.expert_id
  where b.account_id = public.get_user_account_id()
$$;
revoke all on function public.my_booking_consultants() from public, anon;
grant execute on function public.my_booking_consultants() to authenticated;
