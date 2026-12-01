-- ============================================================
-- 22: the deed's purposes and the founder's conditions as structured data
-- So distributions and departures can be checked instead of only evidenced:
--   R06 payouts follow the deed's purposes and shares
--   R09 any departure from a founder's condition has court permission
--   G02 the annual report states which conditions were applied and why not
--   R08 the distribution deadline follows the waqf's financial year and the deed's schedule
-- Records are removed or superseded by status, never deleted (R22).
-- Run on the Masheed project only.
-- ============================================================

-- Financial year and the deed's distribution schedule
alter table public.waqfs add column if not exists fiscal_year_end_month int not null default 12
  check (fiscal_year_end_month between 1 and 12);
alter table public.waqfs add column if not exists distribution_months int not null default 3
  check (distribution_months between 1 and 12);
grant update (fiscal_year_end_month, distribution_months) on public.waqfs to authenticated;

-- Purposes (مصارف الوقف): each named class of beneficiary and its share of the yield
create table if not exists public.waqf_purposes (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 80),
  description text check (description is null or char_length(description) <= 1000),
  share_pct numeric(5,2) check (share_pct is null or (share_pct > 0 and share_pct <= 100)),
  status text not null default 'active' check (status in ('active', 'removed')),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index if not exists waqf_purposes_name on public.waqf_purposes(waqf_id, lower(name)) where status = 'active';

-- Founder's conditions as numbered clauses
create table if not exists public.waqf_conditions (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  clause_no int not null check (clause_no between 1 and 999),
  text text not null check (char_length(text) between 5 and 2000),
  category text not null check (category in ('distribution', 'nazirship', 'investment', 'asset', 'beneficiary', 'other')),
  status text not null default 'active' check (status in ('active', 'amended', 'removed')),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index if not exists waqf_conditions_clause on public.waqf_conditions(waqf_id, clause_no) where status = 'active';

-- Amendments, interpretations and reconciliations of the deed
create table if not exists public.waqf_deed_amendments (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  condition_id uuid references public.waqf_conditions(id) on delete set null,
  kind text not null check (kind in ('amendment', 'interpretation', 'reconciliation')),
  decided_by text not null check (decided_by in ('founder', 'court')),
  decided_at date not null,
  reason text not null check (char_length(reason) between 5 and 2000),
  court_ref text check (court_ref is null or char_length(court_ref) <= 60),
  new_deed_ref text check (new_deed_ref is null or char_length(new_deed_ref) <= 60),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  -- A court decision carries its reference
  check (decided_by <> 'court' or court_ref is not null)
);

-- Yearly log: was each condition applied in the financial year, and if not, why
create table if not exists public.waqf_condition_log (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  condition_id uuid not null references public.waqf_conditions(id) on delete cascade,
  fiscal_year int not null check (fiscal_year between 2000 and 2100),
  applied boolean not null,
  reason text check (reason is null or char_length(reason) <= 2000),
  amendment_id uuid references public.waqf_deed_amendments(id) on delete set null,
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (condition_id, fiscal_year),
  -- A condition not applied needs its reason
  check (applied or reason is not null)
);

-- The linked condition, amendment and log row must all belong to the same waqf
create or replace function public.check_deed_links()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if TG_TABLE_NAME = 'waqf_deed_amendments' and new.condition_id is not null
     and not exists (select 1 from public.waqf_conditions where id = new.condition_id and waqf_id = new.waqf_id) then
    raise exception 'condition_other_waqf';
  end if;
  if TG_TABLE_NAME = 'waqf_condition_log' then
    if not exists (select 1 from public.waqf_conditions where id = new.condition_id and waqf_id = new.waqf_id) then
      raise exception 'condition_other_waqf';
    end if;
    if new.amendment_id is not null
       and not exists (select 1 from public.waqf_deed_amendments where id = new.amendment_id and waqf_id = new.waqf_id) then
      raise exception 'amendment_other_waqf';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists deed_amendment_links on public.waqf_deed_amendments;
create trigger deed_amendment_links before insert or update on public.waqf_deed_amendments
  for each row execute procedure public.check_deed_links();
drop trigger if exists condition_log_links on public.waqf_condition_log;
create trigger condition_log_links before insert or update on public.waqf_condition_log
  for each row execute procedure public.check_deed_links();

-- Access: the waqf's members read; its admin (or a platform admin) writes; nothing is deleted
do $$
declare t text;
begin
  foreach t in array array['waqf_purposes', 'waqf_conditions', 'waqf_deed_amendments', 'waqf_condition_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "%1$s read" on public.%1$I', t);
    execute format('drop policy if exists "%1$s write" on public.%1$I', t);
    execute format('create policy "%1$s read" on public.%1$I for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id())', t);
    execute format('create policy "%1$s write" on public.%1$I for all using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id))', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
    execute format('drop trigger if exists audit_%1$s on public.%1$I', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I for each row execute procedure public.log_changes()', t);
  end loop;
end $$;
-- Amendments are a historical record: written once, never changed
revoke update on public.waqf_deed_amendments from authenticated;
