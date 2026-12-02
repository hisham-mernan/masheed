-- ============================================================
-- 28: revival plans for idle assets (R30)
-- An asset that has earned nothing for two years needs a plan to bring it back into
-- use: lease it, develop it, substitute it (with court permission), invest it, or
-- another route, with a target date and, where the board decided it, the decision.
-- One active plan per asset. A plan is completed or abandoned with an outcome note,
-- never deleted or reopened; extending a plan means closing it and opening a new one,
-- so the history shows every missed date.
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.asset_revival_plans (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  asset_id uuid not null references public.assets(id),
  kind text not null check (kind in ('lease', 'develop', 'substitute', 'invest', 'other')),
  plan text not null check (char_length(plan) between 10 and 4000),
  target_date date not null,
  decision_id uuid references public.decisions(id),
  status text not null default 'active' check (status in ('active', 'completed', 'abandoned')),
  progress_note text check (progress_note is null or char_length(progress_note) between 3 and 2000),
  progress_on date,
  outcome_note text check (outcome_note is null or char_length(outcome_note) between 3 and 2000),
  closed_at timestamptz,
  closed_by uuid references auth.users on delete set null,
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (status = 'active' or outcome_note is not null)
);
create unique index if not exists asset_revival_one_active on public.asset_revival_plans(asset_id) where status = 'active';
create index if not exists asset_revival_waqf on public.asset_revival_plans(waqf_id, status);

alter table public.asset_revival_plans enable row level security;
drop policy if exists "revival read" on public.asset_revival_plans;
drop policy if exists "revival insert" on public.asset_revival_plans;
drop policy if exists "revival update" on public.asset_revival_plans;
create policy "revival read" on public.asset_revival_plans for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "revival insert" on public.asset_revival_plans for insert with check (public.is_waqf_staff(waqf_id));
create policy "revival update" on public.asset_revival_plans for update
  using (public.is_waqf_staff(waqf_id)) with check (public.is_waqf_staff(waqf_id));
revoke all on public.asset_revival_plans from anon, authenticated;
grant select on public.asset_revival_plans to authenticated;
grant insert (waqf_id, asset_id, kind, plan, target_date, decision_id) on public.asset_revival_plans to authenticated;
grant update (status, progress_note, progress_on, outcome_note) on public.asset_revival_plans to authenticated;

create or replace function public.check_revival_plan()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    select waqf_id into new.waqf_id from assets where id = new.asset_id;
    if new.waqf_id is null then raise exception 'asset_missing'; end if;
    if exists (select 1 from assets where id = new.asset_id and status = 'sold') then raise exception 'asset_sold'; end if;
    if new.decision_id is not null and not exists (select 1 from decisions where id = new.decision_id and waqf_id = new.waqf_id) then
      raise exception 'decision_other_waqf';
    end if;
    if new.target_date <= public.riyadh_today() then raise exception 'target_in_past'; end if;
    new.status := 'active'; new.progress_note := null; new.progress_on := null;
    new.outcome_note := null; new.closed_at := null; new.closed_by := null;
    new.created_by := auth.uid();
    return new;
  end if;
  if old.status <> 'active' then raise exception 'plan_closed'; end if;
  if new.progress_on is not null and new.progress_on > public.riyadh_today() then raise exception 'date_in_future'; end if;
  if (new.progress_note is null) <> (new.progress_on is null) then raise exception 'progress_incomplete'; end if;
  if new.status <> 'active' then
    if new.outcome_note is null then raise exception 'outcome_required'; end if;
    new.closed_at := now(); new.closed_by := auth.uid();
  end if;
  return new;
end;
$$;
drop trigger if exists asset_revival_check on public.asset_revival_plans;
create trigger asset_revival_check before insert or update on public.asset_revival_plans
  for each row execute procedure public.check_revival_plan();

drop trigger if exists audit_asset_revival_plans on public.asset_revival_plans;
create trigger audit_asset_revival_plans after insert or update or delete on public.asset_revival_plans
  for each row execute procedure public.log_changes();

-- An asset with a revival plan keeps its history: add it to the delete guard from 25
create or replace function public.guard_record_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'assets' then
    if exists (select 1 from transactions where asset_id = old.id)
       or exists (select 1 from documents where asset_id = old.id)
       or exists (select 1 from contracts where asset_id = old.id)
       or exists (select 1 from maintenance_tasks where asset_id = old.id)
       or exists (select 1 from listing_requests where asset_id = old.id)
       or exists (select 1 from asset_revival_plans where asset_id = old.id) then
      raise exception 'has_records';
    end if;
  elsif tg_table_name = 'beneficiaries' then
    if exists (select 1 from distribution_payouts where beneficiary_id = old.id)
       or exists (select 1 from beneficiary_requests where beneficiary_id = old.id)
       or exists (select 1 from profiles where beneficiary_id = old.id)
       or coalesce(old.wallet_balance, 0) <> 0 then
      raise exception 'has_records';
    end if;
  end if;
  return old;
end;
$$;
