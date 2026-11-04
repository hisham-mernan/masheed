-- ============================================================
-- 19: the fields GAW rules need on the records the waqf already keeps
--   assets        R03 title deed and GAW registration, G03 endowed vs disposable,
--                 G05 valuation date, R26 mortgage or substitution with court permission
--   beneficiaries R10 beneficial-owner fields, R11 verification date, G08 class
--   transactions  R05 the waqf bank account the money moved through
--   contracts     R23 related-party check against the nazirs and their relatives
-- Run on the Masheed project only.
-- ============================================================

-- 1) Assets
alter table public.assets add column if not exists asset_class text not null default 'endowed'
  check (asset_class in ('endowed', 'disposable'));
alter table public.assets add column if not exists deed_number text check (deed_number is null or char_length(deed_number) <= 60);
alter table public.assets add column if not exists deed_date date;
alter table public.assets add column if not exists gaw_asset_ref text check (gaw_asset_ref is null or char_length(gaw_asset_ref) <= 60);
alter table public.assets add column if not exists valuation_date date;
alter table public.assets add column if not exists valuer text check (valuer is null or char_length(valuer) <= 160);
alter table public.assets add column if not exists encumbrance text not null default 'none'
  check (encumbrance in ('none', 'mortgaged', 'substituted'));
alter table public.assets add column if not exists encumbrance_court_ref text check (encumbrance_court_ref is null or char_length(encumbrance_court_ref) <= 60);

-- 2) Beneficiaries
alter table public.beneficiaries add column if not exists nationality text check (nationality is null or char_length(nationality) <= 60);
alter table public.beneficiaries add column if not exists birth_date date;
alter table public.beneficiaries add column if not exists id_expiry date;
alter table public.beneficiaries add column if not exists address text check (address is null or char_length(address) <= 300);
alter table public.beneficiaries add column if not exists iban text check (iban is null or iban ~ '^SA[0-9]{22}$');
alter table public.beneficiaries add column if not exists beneficiary_class text check (beneficiary_class is null or char_length(beneficiary_class) <= 80);
alter table public.beneficiaries add column if not exists verified_at date;

-- 3) Transactions: which waqf account the money went through
alter table public.transactions add column if not exists bank_account_id uuid references public.waqf_bank_accounts(id) on delete restrict;
create index if not exists transactions_bank_account on public.transactions(bank_account_id);

-- 4) Related parties: the nazirs' relatives to the 2nd degree and their companies
create table if not exists public.waqf_related_parties (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 2 and 160),
  id_number text check (id_number is null or id_number ~ '^[0-9]{10}$'),
  relation text not null check (char_length(relation) between 2 and 80),
  nazir_id uuid references public.waqf_nazirs(id) on delete set null,
  status text not null default 'active' check (status in ('active', 'removed')),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists waqf_related_parties_waqf on public.waqf_related_parties(waqf_id, status);
alter table public.waqf_related_parties enable row level security;
drop policy if exists "related parties read" on public.waqf_related_parties;
drop policy if exists "related parties write" on public.waqf_related_parties;
create policy "related parties read" on public.waqf_related_parties for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "related parties write" on public.waqf_related_parties for all
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));
revoke all on public.waqf_related_parties from anon, authenticated;
grant select, insert, update on public.waqf_related_parties to authenticated;

drop trigger if exists audit_waqf_related_parties on public.waqf_related_parties;
create trigger audit_waqf_related_parties after insert or update or delete on public.waqf_related_parties
  for each row execute procedure public.log_changes();

-- 5) Contracts: counterparty ID and an automatic related-party flag
alter table public.contracts add column if not exists counterparty_id text check (counterparty_id is null or counterparty_id ~ '^[0-9]{10}$');
alter table public.contracts add column if not exists related_party boolean not null default false;
alter table public.contracts add column if not exists related_party_match text;
alter table public.contracts add column if not exists disclosed_to_gaw_at date;

-- Flags a contract whose counterparty is a nazir or a listed related party (same ID number,
-- or the same name when either side has no ID). Set by the database, not by the form.
create or replace function public.flag_related_party()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  hit text;
  cp text := lower(trim(new.counterparty));
begin
  select m into hit from (
    select n.full_name || ' (ناظر)' as m from public.waqf_nazirs n
    where n.waqf_id = new.waqf_id and n.status = 'active'
      and ((new.counterparty_id is not null and n.national_id = new.counterparty_id) or lower(trim(n.full_name)) = cp)
    union all
    select r.full_name || ' (' || r.relation || ')' from public.waqf_related_parties r
    where r.waqf_id = new.waqf_id and r.status = 'active'
      and ((new.counterparty_id is not null and r.id_number = new.counterparty_id) or lower(trim(r.full_name)) = cp)
  ) x limit 1;
  new.related_party := hit is not null;
  new.related_party_match := hit;
  return new;
end;
$$;
drop trigger if exists contracts_related_party on public.contracts;
create trigger contracts_related_party before insert or update of counterparty, counterparty_id, waqf_id on public.contracts
  for each row execute procedure public.flag_related_party();

-- Contracts signed before this migration get checked once
update public.contracts set counterparty = counterparty;
