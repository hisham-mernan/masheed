-- ============================================================
-- 30: investment platform preparation (until counsel rules on per-share listings)
-- 1) A listing is published only after two different Masheed platform admins check it:
--    a first review, then the approval. Approval needs the waqf's GAW fundraising
--    licence reference and an expiry date that hasn't passed (R27). No listing can be
--    moved to "trading": nothing is traded on the platform.
-- 2) Investors who sign up on investment.masheedwaqf.com get a plain investor login:
--    no account, no waqf, nothing in the waqf system opens to it. (Before this, the
--    site's sign-up sent a waqf name, which created a whole account and waqf.)
-- 3) Interest registered while signed in is linked to that investor, who can then see
--    their own registered interests and nothing else.
-- Run on the Masheed project only.
-- ============================================================

-- 1) LISTING REVIEW
alter table public.listing_requests
  add column if not exists licence_ref text check (licence_ref is null or char_length(licence_ref) between 2 and 80),
  add column if not exists licence_expires date,
  add column if not exists first_review_by uuid references auth.users on delete set null,
  add column if not exists first_review_at timestamptz,
  add column if not exists approved_by uuid references auth.users on delete set null,
  add column if not exists approved_at timestamptz;

create or replace function public.check_listing_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.first_review_by := null; new.first_review_at := null; new.approved_by := null; new.approved_at := null;
    return new;
  end if;
  -- Reviewer and approver fields are set only here
  new.first_review_by := old.first_review_by; new.first_review_at := old.first_review_at;
  new.approved_by := old.approved_by; new.approved_at := old.approved_at;
  if new.status is not distinct from old.status then return new; end if;
  if not public.is_platform_admin() then raise exception 'not_allowed'; end if;
  if new.status = 'trading' then raise exception 'no_trading'; end if;
  if old.status in ('approved', 'trading', 'rejected') and new.status <> 'withdrawn' then raise exception 'listing_closed'; end if;
  if new.status = 'reviewed' then
    if old.status <> 'pending' then raise exception 'status_invalid'; end if;
    new.first_review_by := auth.uid(); new.first_review_at := now();
  elsif new.status = 'approved' then
    if old.status <> 'reviewed' then raise exception 'needs_first_review'; end if;
    if old.first_review_by = auth.uid() then raise exception 'same_reviewer'; end if;
    if new.licence_ref is null or new.licence_expires is null then raise exception 'licence_missing'; end if;
    if new.licence_expires < public.riyadh_today() then raise exception 'licence_expired'; end if;
    new.approved_by := auth.uid(); new.approved_at := now();
  elsif new.status = 'rejected' then
    if char_length(coalesce(new.review_note, '')) < 5 then raise exception 'reason_required'; end if;
  elsif new.status = 'withdrawn' then
    if char_length(coalesce(new.review_note, '')) < 5 then raise exception 'reason_required'; end if;
  else
    raise exception 'status_invalid';
  end if;
  new.reviewed_at := now();
  return new;
end;
$$;
drop trigger if exists listing_requests_check on public.listing_requests;
create trigger listing_requests_check before insert or update on public.listing_requests
  for each row execute procedure public.check_listing_change();

drop trigger if exists audit_listing_requests on public.listing_requests;
create trigger audit_listing_requests after insert or update or delete on public.listing_requests
  for each row execute procedure public.log_changes();

-- A published listing whose licence has expired leaves the public site
create or replace view public.public_listings as
select
  l.id, l.target_funding, l.price_per_share, l.shares_count, l.status,
  a.name as asset_name, a.category::text as asset_category, w.name as waqf_name, l.created_at,
  l.title, l.category, l.description, l.city, l.expected_return, l.duration_months
from public.listing_requests l
join public.waqfs w on w.id = l.waqf_id
left join public.assets a on a.id = l.asset_id
where l.status in ('approved', 'trading')
  and (l.licence_expires is null or l.licence_expires >= public.riyadh_today());
revoke all on public.public_listings from public;
grant select on public.public_listings to anon, authenticated;

-- 2) INVESTOR LOGINS
alter table public.profiles add column if not exists is_investor boolean not null default false;
alter table public.profiles drop constraint if exists profiles_investor_not_staff;
alter table public.profiles add constraint profiles_investor_not_staff
  check (not is_investor or (waqf_id is null and account_id is null and beneficiary_id is null and not coalesce(is_platform_admin, false)));

-- 3) SIGN-UP — same as 24, plus the investor sign-up from investment.masheedwaqf.com
create or replace function public.handle_new_user()
returns trigger as $$
declare
  new_waqf_id uuid;
  new_acc uuid;
  waqf_name_text text;
  acc_name text;
  acc_phone text;
  invite_code text;
  ben_code text;
  inv record;
begin
  waqf_name_text := new.raw_user_meta_data->>'waqf_name';
  acc_name := nullif(trim(new.raw_user_meta_data->>'account_name'), '');
  acc_phone := new.raw_user_meta_data->>'phone';
  invite_code := nullif(trim(new.raw_user_meta_data->>'invite_code'), '');
  ben_code := nullif(trim(new.raw_user_meta_data->>'beneficiary_code'), '');

  -- An investor from the investment site: a plain login, no account, no waqf
  if coalesce(new.raw_user_meta_data->>'investor', '') = 'true' then
    insert into public.profiles (id, full_name, role, is_investor)
    values (new.id, left(new.raw_user_meta_data->>'full_name', 160), 'viewer', true);
    return new;
  end if;

  -- A beneficiary: no waqf, no account, linked to their own record only
  if ben_code is not null then
    select * into inv from public.beneficiary_invites
    where code = ben_code and used_at is null and expires_at > now() and email = lower(new.email)
    for update;
    if inv.id is null then raise exception 'invite_invalid'; end if;
    if exists (select 1 from public.profiles where beneficiary_id = inv.beneficiary_id) then raise exception 'invite_invalid'; end if;
    update public.beneficiary_invites set used_at = now(), used_by = new.id where id = inv.id;
    insert into public.profiles (id, full_name, role, beneficiary_id)
    values (new.id, left(new.raw_user_meta_data->>'full_name', 160), 'viewer', inv.beneficiary_id);
    return new;
  end if;

  if invite_code is not null then
    select * into inv from public.waqf_invites
    where code = invite_code and used_at is null and expires_at > now() and email = lower(new.email)
    for update;
    if inv.id is null then raise exception 'invite_invalid'; end if;
    update public.waqf_invites set used_at = now(), used_by = new.id where id = inv.id;
    insert into public.profiles (id, full_name, waqf_id, account_id, role)
    values (
      new.id,
      new.raw_user_meta_data->>'full_name',
      inv.waqf_id,
      (select account_id from public.waqfs where id = inv.waqf_id),
      inv.role
    );
    return new;
  end if;

  if acc_name is not null then
    insert into public.accounts (name, phone, owner_id)
    values (left(acc_name, 160), case when acc_phone ~ '^\+?[0-9]{9,15}$' then acc_phone end, new.id)
    returning id into new_acc;
    insert into public.profiles (id, full_name, account_id, role)
    values (new.id, coalesce(new.raw_user_meta_data->>'full_name', acc_name), new_acc, 'admin');
    return new;
  end if;

  -- Legacy path (old register form): account + waqf together
  if waqf_name_text is not null then
    insert into public.accounts (name, owner_id, has_waqf)
    values (left(case when char_length(waqf_name_text) >= 2 then waqf_name_text else 'وقف' end, 160), new.id, true)
    returning id into new_acc;
    insert into public.waqfs (name, account_id) values (waqf_name_text, new_acc) returning id into new_waqf_id;
  end if;

  insert into public.profiles (id, full_name, waqf_id, account_id, role)
  values (
    new.id,
    new.raw_user_meta_data->>'full_name',
    new_waqf_id,
    new_acc,
    case when new_waqf_id is not null then 'admin'::public.user_role else 'viewer'::public.user_role end
  );
  return new;
end;
$$ language plpgsql security definer set search_path = public;


-- my_access also says whether the user is an investor, so the system sends them to the investment site
drop function if exists public.my_access();
create function public.my_access()
returns table (
  account_id uuid, has_waqf boolean, waqf_id uuid, is_admin boolean,
  trial_ends_at timestamptz, tier int, package_id text, package_ends_at timestamptz, is_beneficiary boolean, is_investor boolean
)
language sql stable security definer set search_path = public as $$
  select p.account_id, a.has_waqf, p.waqf_id, coalesce(p.is_platform_admin, false), a.trial_ends_at,
         s.tier, s.package_id, s.ends_at, p.beneficiary_id is not null, coalesce(p.is_investor, false)
  from public.profiles p
  left join public.accounts a on a.id = p.account_id
  left join lateral (
    select k.tier, s.package_id, s.ends_at
    from public.subscriptions s join public.packages k on k.id = s.package_id
    where s.account_id = p.account_id and now() >= s.starts_at and now() < s.ends_at
    order by k.tier desc, s.ends_at desc
    limit 1
  ) s on true
  where p.id = auth.uid()
$$;
revoke all on function public.my_access() from public, anon;
grant execute on function public.my_access() to authenticated;

-- 3) INTERESTS LINKED TO THE SIGNED-IN INVESTOR
alter table public.investment_interests add column if not exists user_id uuid references auth.users on delete set null default auth.uid();
drop policy if exists "interest insert" on public.investment_interests;
create policy "interest insert" on public.investment_interests for insert to anon, authenticated
  with check (status = 'new' and (user_id is null or user_id = auth.uid()));
drop policy if exists "interest read own" on public.investment_interests;
create policy "interest read own" on public.investment_interests for select using (user_id = auth.uid());
grant select on public.investment_interests to authenticated;
