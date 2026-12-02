-- ============================================================
-- 35: official holidays in working days, and every asset valuation kept
-- 1) Masheed's platform admins enter the official holidays as they are announced. Working-day
--    deadlines (GAW updates and notices, beneficiary replies) skip them as well as Friday
--    and Saturday. Nothing is pre-filled: Eid dates follow the official announcement.
-- 2) Each time an asset's valuation or valuation date is recorded, the valuation is kept
--    in a history that can't be edited or deleted, so earlier valuations are not lost.
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.official_holidays (
  day date primary key,
  name text not null check (char_length(name) between 2 and 120),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.official_holidays enable row level security;
drop policy if exists "holidays read" on public.official_holidays;
create policy "holidays read" on public.official_holidays for select using (auth.uid() is not null);
drop policy if exists "holidays add" on public.official_holidays;
create policy "holidays add" on public.official_holidays for insert with check (public.is_platform_admin());
-- A past holiday stays: deadlines already worked out depend on it
drop policy if exists "holidays remove" on public.official_holidays;
create policy "holidays remove" on public.official_holidays for delete
  using (public.is_platform_admin() and day >= public.riyadh_today());
revoke all on public.official_holidays from anon, authenticated;
grant select, insert, delete on public.official_holidays to authenticated;

-- The date n working days after d: Sunday–Thursday, skipping official holidays.
-- Now reads a table, so it is stable rather than immutable.
create or replace function public.add_working_days(d date, n int)
returns date language plpgsql stable security definer set search_path = public as $$
declare
  r date := d;
  k int := 0;
begin
  while k < n loop
    r := r + 1;
    if extract(dow from r) between 0 and 4
       and not exists (select 1 from public.official_holidays h where h.day = r) then
      k := k + 1;
    end if;
  end loop;
  return r;
end;
$$;

-- Valuation history
create table if not exists public.asset_valuations (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references public.assets(id) on delete cascade,
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  valuation numeric(20,2) not null,
  valuation_date date,
  valuer text,
  recorded_by uuid references auth.users on delete set null,
  recorded_at timestamptz not null default now()
);
create index if not exists asset_valuations_asset on public.asset_valuations(asset_id, recorded_at desc);
alter table public.asset_valuations enable row level security;
drop policy if exists "valuations read" on public.asset_valuations;
create policy "valuations read" on public.asset_valuations for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
revoke all on public.asset_valuations from anon, authenticated;
grant select on public.asset_valuations to authenticated;

create or replace function public.track_asset_valuation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.valuation is distinct from old.valuation or new.valuation_date is distinct from old.valuation_date then
    if coalesce(new.valuation, 0) > 0 then
      insert into public.asset_valuations (asset_id, waqf_id, valuation, valuation_date, valuer, recorded_by)
      values (new.id, new.waqf_id, new.valuation, new.valuation_date, new.valuer, auth.uid());
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists assets_valuation_history on public.assets;
create trigger assets_valuation_history after insert or update of valuation, valuation_date on public.assets
  for each row execute procedure public.track_asset_valuation();

-- Start the history with each asset's current valuation
insert into public.asset_valuations (asset_id, waqf_id, valuation, valuation_date, valuer, recorded_at)
select a.id, a.waqf_id, a.valuation, a.valuation_date, a.valuer, coalesce(a.valuation_date::timestamptz, a.created_at, now())
from public.assets a
where coalesce(a.valuation, 0) > 0
  and not exists (select 1 from public.asset_valuations v where v.asset_id = a.id);
