-- ============================================================
-- 24: beneficiary portal
-- A beneficiary signs in to see their entitlement and payouts, read the financial
-- statements the waqf shares with beneficiaries (R13), raise inquiries and complaints
-- (R12), and ask for their address or IBAN to be updated.
--
-- A beneficiary's login is NOT a staff login: its profile has no waqf and no account,
-- so none of the waqf's tables open to it. Everything it sees comes through the
-- portal_* functions below, which only return that beneficiary's own rows.
-- Joining needs a one-time invite issued by the waqf's admin or supervisor, for one
-- beneficiary and one email.
-- Run on the Masheed project only.
-- ============================================================

-- 1) Who is a beneficiary user
alter table public.profiles add column if not exists beneficiary_id uuid unique references public.beneficiaries(id) on delete set null;
alter table public.profiles drop constraint if exists profiles_beneficiary_not_staff;
alter table public.profiles add constraint profiles_beneficiary_not_staff
  check (beneficiary_id is null or (waqf_id is null and account_id is null and not coalesce(is_platform_admin, false)));

create or replace function public.my_beneficiary_id()
returns uuid language sql stable security definer set search_path = public as $$
  select beneficiary_id from public.profiles where id = auth.uid()
$$;
revoke all on function public.my_beneficiary_id() from public, anon;
grant execute on function public.my_beneficiary_id() to authenticated;

-- Staff of a waqf who may handle beneficiaries (admin or supervisor), or a platform admin
create or replace function public.is_waqf_staff(p_waqf uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_platform_admin()
      or exists (select 1 from public.profiles where id = auth.uid() and waqf_id = p_waqf and role in ('admin', 'supervisor'))
$$;
revoke all on function public.is_waqf_staff(uuid) from public, anon;
grant execute on function public.is_waqf_staff(uuid) to authenticated;

-- The waqf's adopted reply period for beneficiary requests, in working days
alter table public.waqfs add column if not exists beneficiary_response_days int not null default 10
  check (beneficiary_response_days between 1 and 60);
grant update (beneficiary_response_days) on public.waqfs to authenticated;

-- 2) Invites
create table if not exists public.beneficiary_invites (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  beneficiary_id uuid not null references public.beneficiaries(id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz,
  used_by uuid references auth.users on delete set null
);
alter table public.beneficiary_invites enable row level security;
revoke all on public.beneficiary_invites from anon, authenticated;

create or replace function public.create_beneficiary_invite(p_beneficiary uuid, p_email text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(p_email));
  b record;
  v_code text;
begin
  select id, waqf_id, status into b from beneficiaries where id = p_beneficiary;
  if b.id is null or not public.is_waqf_staff(b.waqf_id) then raise exception 'not_allowed'; end if;
  if b.status <> 'active' then raise exception 'beneficiary_inactive'; end if;
  if exists (select 1 from profiles where beneficiary_id = p_beneficiary) then raise exception 'already_linked'; end if;
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_invalid'; end if;
  -- A new invite replaces any unused one for the same beneficiary
  update beneficiary_invites set expires_at = now() where beneficiary_id = p_beneficiary and used_at is null and expires_at > now();
  insert into beneficiary_invites (waqf_id, beneficiary_id, email, created_by)
  values (b.waqf_id, p_beneficiary, v_email, auth.uid())
  returning code into v_code;
  return v_code;
end;
$$;
revoke all on function public.create_beneficiary_invite(uuid, text) from public, anon;
grant execute on function public.create_beneficiary_invite(uuid, text) to authenticated;

-- Staff can unlink a portal login (lost phone, wrong person); the login then sees nothing
create or replace function public.unlink_beneficiary_user(p_beneficiary uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from beneficiaries where id = p_beneficiary and public.is_waqf_admin(waqf_id)) then raise exception 'not_allowed'; end if;
  update profiles set beneficiary_id = null where beneficiary_id = p_beneficiary;
end;
$$;
revoke all on function public.unlink_beneficiary_user(uuid) from public, anon;
grant execute on function public.unlink_beneficiary_user(uuid) to authenticated;

-- Which beneficiaries have a portal login. Every member of the waqf sees the status (the
-- compliance score uses it); only staff see the invited email.
create or replace function public.beneficiary_portal_links(p_waqf uuid)
returns table (beneficiary_id uuid, linked boolean, invited_email text, invite_expires timestamptz)
language sql stable security definer set search_path = public as $$
  select b.id,
         exists (select 1 from profiles p where p.beneficiary_id = b.id),
         case when public.is_waqf_staff(p_waqf) then i.email end, i.expires_at
  from beneficiaries b
  left join lateral (
    select email, expires_at from beneficiary_invites
    where beneficiary_id = b.id and used_at is null and expires_at > now()
    order by created_at desc limit 1
  ) i on true
  where b.waqf_id = p_waqf and (public.is_waqf_staff(p_waqf) or public.get_user_waqf_id() = p_waqf)
$$;
revoke all on function public.beneficiary_portal_links(uuid) from public, anon;
grant execute on function public.beneficiary_portal_links(uuid) to authenticated;

-- 3) SIGN-UP — same as 17, plus the beneficiary invite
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

-- my_access also says whether the user is a beneficiary, so the dashboard sends them to the portal
drop function if exists public.my_access();
create function public.my_access()
returns table (
  account_id uuid, has_waqf boolean, waqf_id uuid, is_admin boolean,
  trial_ends_at timestamptz, tier int, package_id text, package_ends_at timestamptz, is_beneficiary boolean
)
language sql stable security definer set search_path = public as $$
  select p.account_id, a.has_waqf, p.waqf_id, coalesce(p.is_platform_admin, false), a.trial_ends_at,
         s.tier, s.package_id, s.ends_at, p.beneficiary_id is not null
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

-- 4) Requests: inquiries, complaints, data updates
create table if not exists public.beneficiary_requests (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  beneficiary_id uuid not null references public.beneficiaries(id) on delete cascade,
  kind text not null check (kind in ('inquiry', 'complaint', 'data_update')),
  subject text not null check (char_length(subject) between 3 and 200),
  body text not null check (char_length(body) between 3 and 4000),
  proposed jsonb,
  status text not null default 'open' check (status in ('open', 'answered', 'rejected')),
  response text check (response is null or char_length(response) between 2 and 4000),
  due_date date not null,
  responded_at timestamptz,
  responded_by uuid references auth.users on delete set null,
  applied_at timestamptz,
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (status = 'open' or (response is not null and responded_at is not null)),
  check (kind = 'data_update' or proposed is null)
);
create index if not exists beneficiary_requests_waqf on public.beneficiary_requests(waqf_id, status, due_date);
create index if not exists beneficiary_requests_ben on public.beneficiary_requests(beneficiary_id, created_at desc);

alter table public.beneficiary_requests enable row level security;
drop policy if exists "ben requests read" on public.beneficiary_requests;
drop policy if exists "ben requests insert" on public.beneficiary_requests;
drop policy if exists "ben requests update" on public.beneficiary_requests;
create policy "ben requests read" on public.beneficiary_requests for select
  using (beneficiary_id = public.my_beneficiary_id() or public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
-- Only the beneficiary raises a request, and only about themselves (the trigger fills waqf, owner and deadline)
create policy "ben requests insert" on public.beneficiary_requests for insert
  with check (beneficiary_id = public.my_beneficiary_id() and status = 'open');
create policy "ben requests update" on public.beneficiary_requests for update
  using (public.is_waqf_staff(waqf_id)) with check (public.is_waqf_staff(waqf_id));

revoke all on public.beneficiary_requests from anon, authenticated;
grant select on public.beneficiary_requests to authenticated;
grant insert (kind, subject, body, proposed) on public.beneficiary_requests to authenticated;
grant update (status, response) on public.beneficiary_requests to authenticated;

create or replace function public.prepare_beneficiary_request()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_days int;
begin
  if tg_op = 'INSERT' then
    new.beneficiary_id := public.my_beneficiary_id();
    if new.beneficiary_id is null then raise exception 'not_beneficiary'; end if;
    select b.waqf_id, w.beneficiary_response_days into new.waqf_id, v_days
      from beneficiaries b join waqfs w on w.id = b.waqf_id where b.id = new.beneficiary_id;
    new.due_date := public.add_working_days(public.riyadh_today(), v_days);
    new.status := 'open';
    new.response := null; new.responded_at := null; new.responded_by := null; new.applied_at := null;
    new.created_by := auth.uid();
    if new.kind = 'data_update' then
      -- Only these fields can be proposed; the IBAN must be a Saudi IBAN
      new.proposed := jsonb_strip_nulls(jsonb_build_object(
        'address', nullif(left(trim(new.proposed->>'address'), 300), ''),
        'iban', nullif(upper(replace(new.proposed->>'iban', ' ', '')), '')));
      if new.proposed = '{}'::jsonb then raise exception 'nothing_proposed'; end if;
      if new.proposed ? 'iban' and new.proposed->>'iban' !~ '^SA[0-9]{22}$' then raise exception 'iban_invalid'; end if;
    else
      new.proposed := null;
    end if;
    -- At most 5 open requests per beneficiary
    if (select count(*) from beneficiary_requests where beneficiary_id = new.beneficiary_id and status = 'open') >= 5 then
      raise exception 'too_many_open';
    end if;
  else
    if old.status <> 'open' and (new.status, new.response) is distinct from (old.status, old.response) then raise exception 'request_closed'; end if;
    if new.status <> 'open' and old.status = 'open' then
      new.responded_at := now();
      new.responded_by := auth.uid();
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists beneficiary_requests_prepare on public.beneficiary_requests;
create trigger beneficiary_requests_prepare before insert or update on public.beneficiary_requests
  for each row execute procedure public.prepare_beneficiary_request();

drop trigger if exists audit_beneficiary_requests on public.beneficiary_requests;
create trigger audit_beneficiary_requests after insert or update or delete on public.beneficiary_requests
  for each row execute procedure public.log_changes();

-- The waqf's admin applies a data update; the beneficiary record changes and the request is answered
create or replace function public.apply_beneficiary_update(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  select * into r from beneficiary_requests where id = p_request for update;
  if r.id is null or not public.is_waqf_admin(r.waqf_id) then raise exception 'not_allowed'; end if;
  if r.kind <> 'data_update' or r.status <> 'open' then raise exception 'request_closed'; end if;
  update beneficiaries set
    address = coalesce(r.proposed->>'address', address),
    iban = coalesce(r.proposed->>'iban', iban),
    verified_at = public.riyadh_today()
  where id = r.beneficiary_id;
  update beneficiary_requests set status = 'answered', response = 'طُبّق التحديث على سجلك.', applied_at = now() where id = p_request;
end;
$$;
revoke all on function public.apply_beneficiary_update(uuid) from public, anon;
grant execute on function public.apply_beneficiary_update(uuid) to authenticated;

-- 5) Statements shared with beneficiaries (R13): totals for a period, worked out from the ledger
create table if not exists public.beneficiary_statements (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  income numeric(20,2) not null,
  expenses numeric(20,2) not null,
  distributed numeric(20,2) not null,
  note text check (note is null or char_length(note) <= 2000),
  status text not null default 'published' check (status in ('published', 'withdrawn')),
  published_at timestamptz not null default now(),
  published_by uuid references auth.users on delete set null default auth.uid(),
  check (period_end >= period_start)
);
create index if not exists beneficiary_statements_waqf on public.beneficiary_statements(waqf_id, published_at desc);
alter table public.beneficiary_statements enable row level security;
drop policy if exists "statements read" on public.beneficiary_statements;
drop policy if exists "statements update" on public.beneficiary_statements;
create policy "statements read" on public.beneficiary_statements for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "statements update" on public.beneficiary_statements for update
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));
revoke all on public.beneficiary_statements from anon, authenticated;
grant select on public.beneficiary_statements to authenticated;
grant update (status) on public.beneficiary_statements to authenticated;

drop trigger if exists audit_beneficiary_statements on public.beneficiary_statements;
create trigger audit_beneficiary_statements after insert or update or delete on public.beneficiary_statements
  for each row execute procedure public.log_changes();

create or replace function public.publish_beneficiary_statement(p_waqf uuid, p_from date, p_to date, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not public.is_waqf_admin(p_waqf) then raise exception 'not_allowed'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'period_invalid'; end if;
  if p_to > public.riyadh_today() then raise exception 'period_in_future'; end if;
  insert into beneficiary_statements (waqf_id, period_start, period_end, income, expenses, distributed, note)
  select p_waqf, p_from, p_to,
         coalesce(sum(amount) filter (where type = 'income'), 0),
         coalesce(sum(amount) filter (where type = 'expense'), 0),
         coalesce(sum(amount) filter (where type = 'distribution'), 0),
         nullif(left(trim(p_note), 2000), '')
    from transactions where waqf_id = p_waqf and transaction_date between p_from and p_to
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.publish_beneficiary_statement(uuid, date, date, text) from public, anon;
grant execute on function public.publish_beneficiary_statement(uuid, date, date, text) to authenticated;

-- 6) What the portal reads: the signed-in beneficiary's own data only
create or replace function public.portal_me()
returns table (beneficiary_name text, waqf_name text, beneficiary_class text, shares_owned numeric, total_shares numeric,
               wallet_balance numeric, status text, iban_last4 text, address text, verified_at date, response_days int)
language sql stable security definer set search_path = public as $$
  select b.name, w.name, b.beneficiary_class, b.shares_owned, w.total_shares, b.wallet_balance, b.status::text,
         right(b.iban, 4), b.address, b.verified_at, w.beneficiary_response_days
  from beneficiaries b join waqfs w on w.id = b.waqf_id
  where b.id = public.my_beneficiary_id()
$$;

create or replace function public.portal_payouts()
returns table (distribution_date date, amount numeric, shares_at_time numeric, status text)
language sql stable security definer set search_path = public as $$
  select d.distribution_date, p.amount, p.shares_at_time, p.status
  from distribution_payouts p join distributions d on d.id = p.distribution_id
  where p.beneficiary_id = public.my_beneficiary_id()
  order by d.distribution_date desc, p.created_at desc
  limit 100
$$;

create or replace function public.portal_statements()
returns table (id uuid, period_start date, period_end date, income numeric, expenses numeric, distributed numeric, note text, published_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.id, s.period_start, s.period_end, s.income, s.expenses, s.distributed, s.note, s.published_at
  from beneficiary_statements s
  where s.status = 'published'
    and s.waqf_id = (select waqf_id from beneficiaries where id = public.my_beneficiary_id())
  order by s.period_end desc
  limit 20
$$;

revoke all on function public.portal_me() from public, anon;
revoke all on function public.portal_payouts() from public, anon;
revoke all on function public.portal_statements() from public, anon;
grant execute on function public.portal_me() to authenticated;
grant execute on function public.portal_payouts() to authenticated;
grant execute on function public.portal_statements() to authenticated;
