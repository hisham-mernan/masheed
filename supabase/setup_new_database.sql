-- ==========================================
-- MASHEED — FULL DATABASE SETUP (fresh Supabase project)
-- Generated from supabase/migrations/ (initial_schema → 41) in order.
-- Run once, in the Supabase SQL Editor or with `node scripts/deploy_schema.js`.
-- ==========================================

-- Safety: initial_schema drops and recreates profiles, assets, transactions, ...
-- Refuse to run anywhere those already exist, so this can never wipe a live database.
do $$
begin
  if to_regclass('public.profiles') is not null or to_regclass('public.waqfs') is not null then
    raise exception 'public.profiles/public.waqfs already exist — this script is only for an empty Masheed project';
  end if;
end $$;


-- >>>>>>>>>> initial_schema.sql
-- ==========================================
-- MASHEED ERP – INITIAL SCHEMA MIGRATION
-- Project: Saudi Awqaf Management System
-- ==========================================

-- 0. CLEANUP (For re-runs)
drop table if exists public.audit_logs cascade;
drop table if exists public.beneficiaries cascade;
drop table if exists public.transactions cascade;
drop table if exists public.assets cascade;
drop table if exists public.profiles cascade;
drop table if exists public.waqfs cascade;
drop type if exists public.transaction_type cascade;
drop type if exists public.asset_category cascade;
drop type if exists public.user_role cascade;
drop function if exists public.handle_new_user cascade;
drop function if exists public.log_changes cascade;

-- 1. EXTENSIONS
create extension if not exists pgcrypto;

-- 2. ENUMS & TYPES
create type public.user_role as enum ('admin', 'supervisor', 'auditor', 'viewer');
create type public.asset_category as enum ('real_estate', 'agricultural', 'investment', 'cash');
create type public.transaction_type as enum ('income', 'expense', 'distribution');

-- 3. TABLES

-- Waqf Entities (Endowments)
create table public.waqfs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  registration_number text unique,
  description text,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

-- User Profiles (linked to auth.users)
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  waqf_id uuid references public.waqfs(id),
  full_name text,
  role public.user_role default 'viewer',
  created_at timestamptz default now()
);

-- Assets (Properties, Farms, Portfolios)
create table public.assets (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) not null,
  name text not null,
  category public.asset_category not null,
  valuation numeric(20,2) default 0,
  location text,
  status text default 'active',
  qr_code text,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

-- Transactions (Ledger)
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) not null,
  asset_id uuid references public.assets(id),
  amount numeric(20,2) not null,
  type public.transaction_type not null,
  category text, -- e.g., 'rent', 'dividend', 'maintenance'
  is_yield boolean default true, -- true = Ri'a (income), false = Asl (principal)
  description text,
  reference_no text, -- For ZATCA/Receipts
  transaction_date date default current_date,
  created_at timestamptz default now()
);

-- Beneficiaries
create table public.beneficiaries (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) not null,
  name text not null,
  contact_info text,
  bank_details text,
  created_at timestamptz default now()
);

-- Audit Logs
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id),
  waqf_id uuid references public.waqfs(id),
  action text not null,
  entity_type text,
  entity_id uuid,
  changes jsonb,
  created_at timestamptz default now()
);

-- 4. ROW LEVEL SECURITY (RLS)

-- Enable RLS
alter table public.waqfs enable row level security;
alter table public.profiles enable row level security;
alter table public.assets enable row level security;
alter table public.transactions enable row level security;
alter table public.beneficiaries enable row level security;
alter table public.audit_logs enable row level security;

-- Policies: Profiles (Users see their own, admins see all in Waqf)
create policy "Users can view their own profile"
  on public.profiles for select
  using ( auth.uid() = id );

-- Policies: Multi-tenancy (Restrict by waqf_id)
create policy "Waqf access: Profiles"
  on public.profiles for all
  using ( waqf_id in (select waqf_id from public.profiles where id = auth.uid()) );

create policy "Users can update own profile"
  on public.profiles for update
  using ( auth.uid() = id );

create policy "Waqf access: Waqfs"
  on public.waqfs for select
  using ( id in (select waqf_id from public.profiles where id = auth.uid()) );

create policy "Users can create a Waqf"
  on public.waqfs for insert
  with check ( auth.role() = 'authenticated' );

create policy "Waqf access: Assets"
  on public.assets for all
  using ( waqf_id in (select waqf_id from public.profiles where id = auth.uid()) );

create policy "Waqf access: Transactions"
  on public.transactions for all
  using ( waqf_id in (select waqf_id from public.profiles where id = auth.uid()) );

create policy "Waqf access: Beneficiaries"
  on public.beneficiaries for all
  using ( waqf_id in (select waqf_id from public.profiles where id = auth.uid()) );

create policy "Waqf access: Audit Logs"
  on public.audit_logs for select
  using ( waqf_id in (select waqf_id from public.profiles where id = auth.uid()) );

-- 5. TRIGGERS & FUNCTIONS

-- Trigger to create profile on signup
create or replace function public.handle_new_user()
returns trigger as $$
declare
  new_waqf_id uuid;
  waqf_name_text text;
begin
  -- Extract waqf name from metadata
  waqf_name_text := new.raw_user_meta_data->>'waqf_name';
  
  -- If a waqf name was provided, create it
  if waqf_name_text is not null then
    insert into public.waqfs (name)
    values (waqf_name_text)
    returning id into new_waqf_id;
  end if;

  insert into public.profiles (id, full_name, waqf_id, role)
  values (
    new.id, 
    new.raw_user_meta_data->>'full_name', 
    new_waqf_id,
    case when new_waqf_id is not null then 'admin'::public.user_role else 'viewer'::public.user_role end
  );
  return new;
end;
$$ language plpgsql security definer;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Audit Log Function (Generic)
create or replace function public.log_changes()
returns trigger as $$
begin
  insert into public.audit_logs (user_id, waqf_id, action, entity_type, entity_id, changes)
  values (
    auth.uid(),
    (select waqf_id from public.profiles where id = auth.uid()),
    TG_OP,
    TG_TABLE_NAME,
    case
      when TG_OP = 'DELETE' then OLD.id
      else NEW.id
    end,
    case
      when TG_OP = 'INSERT' then jsonb_build_object('new', to_jsonb(NEW))
      when TG_OP = 'UPDATE' then jsonb_build_object('old', to_jsonb(OLD), 'new', to_jsonb(NEW))
      else jsonb_build_object('old', to_jsonb(OLD))
    end
  );
  return null;
end;
$$ language plpgsql security definer;

-- Apply audit to core tables
create trigger audit_assets after insert or update or delete on public.assets for each row execute procedure public.log_changes();
create trigger audit_transactions after insert or update or delete on public.transactions for each row execute procedure public.log_changes();


-- >>>>>>>>>> 02_update_schema.sql
-- ==========================================
-- MASHEED ERP – SCHEMA UPDATE MIGRATION (V2)
-- Tokenization, Waqf Types, and Real Data Support
-- ==========================================

-- 1. ENUMS (New Types)
create type public.waqf_type as enum ('khairi', 'ahli', 'mushtarak');
create type public.beneficiary_status as enum ('active', 'suspended', 'deceased');

-- 2. ALTER WAQFS TABLE
-- Adding waqf_type and total_shares for tokenization (ERP logic)
alter table public.waqfs
  add column if not exists type public.waqf_type default 'khairi',
  add column if not exists total_shares numeric(20,2) default 100.00; -- Can represent 100% or absolute number of shares (tokens)

-- 3. ALTER BENEFICIARIES TABLE
-- Adding shares for the tokenization/ERP distribution logic
alter table public.beneficiaries
  add column if not exists shares_owned numeric(20,2) default 0.00,
  add column if not exists status public.beneficiary_status default 'active',
  add column if not exists national_id text,
  add column if not exists wallet_balance numeric(20,2) default 0.00; -- To hold undistributed funds

-- 4. ERP DISTRIBUTION SYSTEM (New Tables)
-- Track distributions to beneficiaries based on their shares
create table public.distributions (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) not null,
  transaction_id uuid references public.transactions(id), -- the source income transaction
  total_amount numeric(20,2) not null,
  distribution_date date default current_date,
  status text default 'pending', -- pending, completed
  created_at timestamptz default now()
);

-- Individual payout records for each beneficiary per distribution
create table public.distribution_payouts (
  id uuid primary key default gen_random_uuid(),
  distribution_id uuid references public.distributions(id) on delete cascade not null,
  beneficiary_id uuid references public.beneficiaries(id) not null,
  amount numeric(20,2) not null,
  shares_at_time numeric(20,2) not null, -- snapshot of shares owned when distributed
  status text default 'unpaid', -- unpaid, transferred
  created_at timestamptz default now()
);

-- Enable RLS on new tables
alter table public.distributions enable row level security;
alter table public.distribution_payouts enable row level security;

-- Policies for new tables
create policy "Waqf access: Distributions"
  on public.distributions for all
  using ( waqf_id in (select waqf_id from public.profiles where id = auth.uid()) );

create policy "Waqf access: Distribution Payouts"
  on public.distribution_payouts for all
  using ( 
    distribution_id in (
      select id from public.distributions 
      where waqf_id in (select waqf_id from public.profiles where id = auth.uid())
    ) 
  );

-- 5. Helper Function: Calculate distribution amounts based on shares
create or replace function public.calculate_distribution(p_distribution_id uuid)
returns void as $$
declare
  v_waqf_id uuid;
  v_total_amount numeric;
  v_total_shares numeric;
  b record;
  v_payout numeric;
begin
  -- Get distribution details
  select waqf_id, total_amount into v_waqf_id, v_total_amount 
  from public.distributions where id = p_distribution_id;

  -- Get total shares for the waqf
  select total_shares into v_total_shares 
  from public.waqfs where id = v_waqf_id;

  if v_total_shares <= 0 then
    raise exception 'Waqf has 0 total shares';
  end if;

  -- Loop through active beneficiaries and create payouts
  for b in select id, shares_owned from public.beneficiaries where waqf_id = v_waqf_id and status = 'active' and shares_owned > 0
  loop
    v_payout := (b.shares_owned / v_total_shares) * v_total_amount;
    
    insert into public.distribution_payouts (distribution_id, beneficiary_id, amount, shares_at_time)
    values (p_distribution_id, b.id, v_payout, b.shares_owned);
    
    -- Update beneficiary wallet (optional, if keeping track internally)
    update public.beneficiaries 
    set wallet_balance = wallet_balance + v_payout 
    where id = b.id;
  end loop;

  update public.distributions set status = 'completed' where id = p_distribution_id;
end;
$$ language plpgsql security definer;


-- >>>>>>>>>> 03_workflow_roles.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V3
-- Real Workflow: Roles enforcement, Distribution engine, Full audit
-- ==========================================

-- 1. Helper: current user's role
create or replace function public.my_role()
returns public.user_role
language sql security definer stable as $$
  select role from public.profiles where id = auth.uid();
$$;

-- Helper: current user's waqf (security definer, so RLS policies can call it
-- without re-entering the profiles policies)
create or replace function public.get_user_waqf_id()
returns uuid
language sql security definer stable as $$
  select waqf_id from public.profiles where id = auth.uid();
$$;

-- 2. ATOMIC DISTRIBUTION ENGINE
-- One RPC does the whole workflow: validate -> distribute -> ledger -> audit
create or replace function public.distribute_yield(p_amount numeric)
returns uuid as $$
declare
  v_waqf uuid;
  v_total_shares numeric;
  v_available numeric;
  v_dist_id uuid;
  b record;
  v_payout numeric;
begin
  v_waqf := public.get_user_waqf_id();
  if v_waqf is null then
    raise exception 'لا يوجد وقف مرتبط بحسابك';
  end if;

  if public.my_role() not in ('admin','supervisor') then
    raise exception 'غير مصرح: التوزيع متاح للمدير والمشرف فقط';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'المبلغ يجب أن يكون أكبر من صفر';
  end if;

  -- Available yield = income (Ri'a) - previous distributions
  select coalesce(sum(amount) filter (where type = 'income' and is_yield), 0)
       - coalesce(sum(amount) filter (where type = 'distribution'), 0)
    into v_available
    from public.transactions
   where waqf_id = v_waqf;

  if p_amount > v_available then
    raise exception 'المبلغ يتجاوز الريع المتاح للتوزيع (% ر.س)', v_available;
  end if;

  select total_shares into v_total_shares from public.waqfs where id = v_waqf;
  if coalesce(v_total_shares, 0) <= 0 then
    raise exception 'الوقف بدون أسهم (total_shares = 0)';
  end if;

  insert into public.distributions (waqf_id, total_amount, status)
  values (v_waqf, p_amount, 'pending')
  returning id into v_dist_id;

  for b in
    select id, shares_owned from public.beneficiaries
    where waqf_id = v_waqf and status = 'active' and shares_owned > 0
  loop
    v_payout := round((b.shares_owned / v_total_shares) * p_amount, 2);
    insert into public.distribution_payouts (distribution_id, beneficiary_id, amount, shares_at_time)
    values (v_dist_id, b.id, v_payout, b.shares_owned);
    update public.beneficiaries
       set wallet_balance = wallet_balance + v_payout
     where id = b.id;
  end loop;

  -- Ledger entry so the distribution appears in finance & dashboard totals
  insert into public.transactions (waqf_id, amount, type, category, is_yield, description, reference_no)
  values (v_waqf, p_amount, 'distribution', 'distribution', false,
          'توزيع ريع آلي على المستفيدين حسب الأسهم', 'DIST-' || v_dist_id::text);

  update public.distributions set status = 'completed' where id = v_dist_id;
  return v_dist_id;
end;
$$ language plpgsql security definer;

-- 3. SIGNUP TRIGGER: support joining an existing waqf (invite flow)
create or replace function public.handle_new_user()
returns trigger as $$
declare
  new_waqf_id uuid;
  waqf_name_text text;
  invite_waqf uuid;
  req_role text;
begin
  waqf_name_text := new.raw_user_meta_data->>'waqf_name';
  invite_waqf := nullif(new.raw_user_meta_data->>'invite_waqf_id', '')::uuid;
  req_role := new.raw_user_meta_data->>'role';

  if invite_waqf is not null and exists (select 1 from public.waqfs where id = invite_waqf) then
    -- Join an existing waqf with a requested (non-admin) role
    insert into public.profiles (id, full_name, waqf_id, role)
    values (
      new.id,
      new.raw_user_meta_data->>'full_name',
      invite_waqf,
      case
        when req_role in ('supervisor','auditor','viewer') then req_role::public.user_role
        else 'viewer'::public.user_role
      end
    );
    return new;
  end if;

  if waqf_name_text is not null then
    insert into public.waqfs (name) values (waqf_name_text) returning id into new_waqf_id;
  end if;

  insert into public.profiles (id, full_name, waqf_id, role)
  values (
    new.id,
    new.raw_user_meta_data->>'full_name',
    new_waqf_id,
    case when new_waqf_id is not null then 'admin'::public.user_role else 'viewer'::public.user_role end
  );
  return new;
end;
$$ language plpgsql security definer;

-- 4. AUDIT COVERAGE: beneficiaries + distributions
drop trigger if exists audit_beneficiaries on public.beneficiaries;
create trigger audit_beneficiaries after insert or update or delete on public.beneficiaries
  for each row execute procedure public.log_changes();

drop trigger if exists audit_distributions on public.distributions;
create trigger audit_distributions after insert or update or delete on public.distributions
  for each row execute procedure public.log_changes();

-- 5. ROLE-AWARE RLS (replace permissive "for all" policies)
-- Assets
drop policy if exists "Waqf access: Assets" on public.assets;
create policy "assets read"   on public.assets for select using (waqf_id = public.get_user_waqf_id());
create policy "assets insert" on public.assets for insert with check (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "assets update" on public.assets for update using (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "assets delete" on public.assets for delete using (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin');

-- Transactions
drop policy if exists "Waqf access: Transactions" on public.transactions;
create policy "tx read"   on public.transactions for select using (waqf_id = public.get_user_waqf_id());
create policy "tx insert" on public.transactions for insert with check (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "tx update" on public.transactions for update using (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "tx delete" on public.transactions for delete using (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin');

-- Beneficiaries
drop policy if exists "Waqf access: Beneficiaries" on public.beneficiaries;
create policy "ben read"   on public.beneficiaries for select using (waqf_id = public.get_user_waqf_id());
create policy "ben insert" on public.beneficiaries for insert with check (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "ben update" on public.beneficiaries for update using (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "ben delete" on public.beneficiaries for delete using (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin');

-- Distributions (writes go through distribute_yield RPC only)
drop policy if exists "Waqf access: Distributions" on public.distributions;
create policy "dist read" on public.distributions for select using (waqf_id = public.get_user_waqf_id());

-- Distribution payouts (read-only for users; written by the RPC)
drop policy if exists "Waqf access: Distribution Payouts" on public.distribution_payouts;
create policy "payouts read" on public.distribution_payouts for select
  using (distribution_id in (select id from public.distributions where waqf_id = public.get_user_waqf_id()));

-- 6. OLD FUNCTION kept for backward compatibility
-- (calculate_distribution remains; new flow uses distribute_yield)


-- >>>>>>>>>> 04_tasks_documents.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V4
-- Maintenance tasks + Document archive (human-driven workflows)
-- ==========================================

-- 1. Maintenance tasks (per asset, human managed)
create table if not exists public.maintenance_tasks (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) not null,
  asset_id uuid references public.assets(id) on delete set null,
  title text not null,
  priority text not null default 'scheduled', -- urgent | in_progress | scheduled
  status text not null default 'open',        -- open | done | cancelled
  due_date date,
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz default now(),
  completed_at timestamptz
);

alter table public.maintenance_tasks enable row level security;

create policy "tasks read"   on public.maintenance_tasks for select using (waqf_id = public.get_user_waqf_id());
create policy "tasks insert" on public.maintenance_tasks for insert with check (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "tasks update" on public.maintenance_tasks for update using (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "tasks delete" on public.maintenance_tasks for delete using (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin');

drop trigger if exists audit_tasks on public.maintenance_tasks;
create trigger audit_tasks after insert or update or delete on public.maintenance_tasks
  for each row execute procedure public.log_changes();

-- 2. Document archive (OCR / scanned deeds)
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) not null,
  asset_id uuid references public.assets(id) on delete set null,
  doc_type text not null default 'sukuk',   -- sukuk | contract | receipt | other
  title text not null,
  reference_no text,
  doc_date text,
  conditions_text text,                      -- شروط الواقف
  file_name text,
  file_data text,                            -- base64 payload of the scan (small files)
  uploaded_by uuid references public.profiles(id),
  created_at timestamptz default now()
);

alter table public.documents enable row level security;

create policy "docs read"   on public.documents for select using (waqf_id = public.get_user_waqf_id());
create policy "docs insert" on public.documents for insert with check (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor'));
create policy "docs delete" on public.documents for delete using (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin');

drop trigger if exists audit_documents on public.documents;
create trigger audit_documents after insert or update or delete on public.documents
  for each row execute procedure public.log_changes();


-- >>>>>>>>>> 05_platform_admin_settle.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V5
-- Platform admin (sees all waqfs) + wallet settlement RPC
-- ==========================================

-- 1. Platform admin flag
alter table public.profiles add column if not exists is_platform_admin boolean default false;

-- Platform admins are Masheed staff, set one by one in the SQL editor:
--   update public.profiles set is_platform_admin = true where id = '<staff user id>';

create or replace function public.is_platform_admin()
returns boolean language sql security definer stable as $$
  select coalesce((select is_platform_admin from public.profiles where id = auth.uid()), false);
$$;

-- 2. RLS: platform admin sees/writes all waqfs
-- assets
drop policy if exists "assets read" on public.assets;
drop policy if exists "assets insert" on public.assets;
drop policy if exists "assets update" on public.assets;
drop policy if exists "assets delete" on public.assets;
create policy "assets read"   on public.assets for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "assets insert" on public.assets for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "assets update" on public.assets for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "assets delete" on public.assets for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

-- transactions
drop policy if exists "tx read" on public.transactions;
drop policy if exists "tx insert" on public.transactions;
drop policy if exists "tx update" on public.transactions;
drop policy if exists "tx delete" on public.transactions;
create policy "tx read"   on public.transactions for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "tx insert" on public.transactions for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "tx update" on public.transactions for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "tx delete" on public.transactions for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

-- beneficiaries
drop policy if exists "ben read" on public.beneficiaries;
drop policy if exists "ben insert" on public.beneficiaries;
drop policy if exists "ben update" on public.beneficiaries;
drop policy if exists "ben delete" on public.beneficiaries;
create policy "ben read"   on public.beneficiaries for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "ben insert" on public.beneficiaries for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "ben update" on public.beneficiaries for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "ben delete" on public.beneficiaries for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

-- distributions / payouts
drop policy if exists "dist read" on public.distributions;
create policy "dist read" on public.distributions for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());

drop policy if exists "payouts read" on public.distribution_payouts;
create policy "payouts read" on public.distribution_payouts for select
  using (public.is_platform_admin() or distribution_id in (select id from public.distributions where waqf_id = public.get_user_waqf_id()));
create policy "payouts update" on public.distribution_payouts for update
  using (public.is_platform_admin() or (distribution_id in (select id from public.distributions where waqf_id = public.get_user_waqf_id()) and public.my_role() in ('admin','supervisor')));

-- tasks
drop policy if exists "tasks read" on public.maintenance_tasks;
drop policy if exists "tasks insert" on public.maintenance_tasks;
drop policy if exists "tasks update" on public.maintenance_tasks;
drop policy if exists "tasks delete" on public.maintenance_tasks;
create policy "tasks read"   on public.maintenance_tasks for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "tasks insert" on public.maintenance_tasks for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "tasks update" on public.maintenance_tasks for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "tasks delete" on public.maintenance_tasks for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

-- documents
drop policy if exists "docs read" on public.documents;
drop policy if exists "docs insert" on public.documents;
drop policy if exists "docs delete" on public.documents;
create policy "docs read"   on public.documents for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "docs insert" on public.documents for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "docs delete" on public.documents for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

-- waqfs: platform admin reads all
drop policy if exists "Waqf access: Waqfs" on public.waqfs;
create policy "Waqf access: Waqfs" on public.waqfs for select
  using (public.is_platform_admin() or id = public.get_user_waqf_id());

-- audit logs
drop policy if exists "Waqf access: Audit Logs" on public.audit_logs;
create policy "Waqf access: Audit Logs" on public.audit_logs for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());

-- profiles: platform admin sees all profiles
drop policy if exists "Waqf access: Profiles" on public.profiles;
create policy "Waqf access: Profiles" on public.profiles for all
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());

-- 3. Wallet settlement: mark unpaid payouts as transferred and zero wallets
create or replace function public.settle_wallets()
returns integer as $$
declare
  v_waqf uuid;
  v_count integer;
begin
  v_waqf := public.get_user_waqf_id();
  if v_waqf is null and not public.is_platform_admin() then
    raise exception 'لا يوجد وقف مرتبط بحسابك';
  end if;
  if public.my_role() not in ('admin','supervisor') then
    raise exception 'غير مصرح: الصرف متاح للمدير والمشرف فقط';
  end if;

  update public.distribution_payouts p
     set status = 'transferred'
    from public.distributions d
   where p.distribution_id = d.id
     and p.status = 'unpaid'
     and (v_waqf is null or d.waqf_id = v_waqf);
  get diagnostics v_count = row_count;

  update public.beneficiaries
     set wallet_balance = 0
   where wallet_balance > 0
     and (v_waqf is null or waqf_id = v_waqf);

  return v_count;
end;
$$ language plpgsql security definer;

-- 6. FIX: remove legacy single-arg overload (breaks PostgREST dispatch)
drop function if exists public.distribute_yield(numeric);


-- >>>>>>>>>> 06_approvals.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V6
-- Maker–Checker approval engine
-- التوزيع والتسوية يصبحان طلبات تمر بمعتمد مختلف عن المنشئ
-- ==========================================

-- 1. Approval requests table
create table if not exists public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) not null,
  type text not null check (type in ('distribute_yield', 'settle_wallets')),
  amount numeric(20,2),                     -- للتوزيع؛ null للتسوية
  status text not null default 'pending' check (status in ('pending','approved','rejected','executed','cancelled')),
  created_by uuid references public.profiles(id) not null,
  created_at timestamptz default now(),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  decision_note text,
  executed_by uuid references public.profiles(id),
  executed_at timestamptz,
  result jsonb                              -- نتيجة التنفيذ (مثلاً distribution_id)
);

alter table public.approval_requests enable row level security;

-- قراءة: أعضاء الوقف + مدير المنصة
create policy "approvals read" on public.approval_requests for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());

-- إنشاء: المدير والمشرف فقط (Maker)
create policy "approvals insert" on public.approval_requests for insert
  with check ((public.is_platform_admin() or waqf_id = public.get_user_waqf_id())
              and public.my_role() in ('admin','supervisor'));

-- لا تحديث مباشر: القرار والتنفيذ عبر RPC فقط (Security Definer)

drop trigger if exists audit_approvals on public.approval_requests;
create trigger audit_approvals after insert or update or delete on public.approval_requests
  for each row execute procedure public.log_changes();

-- 2. قرار الاعتماد (Checker) — يجب أن يكون شخصاً مختلفاً عن المنشئ
create or replace function public.decide_approval(p_id uuid, p_decision text, p_note text default null)
returns uuid as $$
declare
  v_req public.approval_requests%rowtype;
begin
  select * into v_req from public.approval_requests where id = p_id;
  if not found then raise exception 'الطلب غير موجود'; end if;

  if not (public.is_platform_admin() or v_req.waqf_id = public.get_user_waqf_id()) then
    raise exception 'غير مصرح: الطلب ليس ضمن وقفك';
  end if;
  if public.my_role() not in ('admin','supervisor') then
    raise exception 'غير مصرح: الاعتماد متاح للمدير والمشرف فقط';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'لا يمكن اتخاذ قرار: حالة الطلب "%"', v_req.status;
  end if;
  if v_req.created_by = auth.uid() then
    raise exception 'مبدأ الفصل بين المهام: لا يمكنك اعتماد طلب أنشأته بنفسك — يجب أن يعتمد شخص آخر';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'قرار غير صالح';
  end if;

  update public.approval_requests
     set status = p_decision,
         decided_by = auth.uid(),
         decided_at = now(),
         decision_note = p_note
   where id = p_id;

  return p_id;
end;
$$ language plpgsql security definer;

-- 3. تنفيذ طلب معتمد
create or replace function public.execute_approval(p_id uuid)
returns jsonb as $$
declare
  v_req public.approval_requests%rowtype;
  v_result jsonb;
  v_dist uuid;
  v_count integer;
begin
  select * into v_req from public.approval_requests where id = p_id;
  if not found then raise exception 'الطلب غير موجود'; end if;

  if not (public.is_platform_admin() or v_req.waqf_id = public.get_user_waqf_id()) then
    raise exception 'غير مصرح: الطلب ليس ضمن وقفك';
  end if;
  if public.my_role() not in ('admin','supervisor') then
    raise exception 'غير مصرح: التنفيذ متاح للمدير والمشرف فقط';
  end if;
  if v_req.status = 'executed' then
    raise exception 'هذا الطلب نُفّذ بالفعل';
  end if;
  if v_req.status <> 'approved' then
    raise exception 'لا يمكن التنفيذ قبل الاعتماد (الحالة الحالية: %)', v_req.status;
  end if;

  if v_req.type = 'distribute_yield' then
    v_dist := public.distribute_yield(v_req.amount, v_req.waqf_id);
    v_result := jsonb_build_object('distribution_id', v_dist);
  elsif v_req.type = 'settle_wallets' then
    -- تصفية محافظ الوقف المطلوب مباشرة (لا تعتمد على جلسة المنفذ)
    update public.distribution_payouts p
       set status = 'transferred'
      from public.distributions d
     where p.distribution_id = d.id
       and p.status = 'unpaid'
       and d.waqf_id = v_req.waqf_id;
    get diagnostics v_count = row_count;

    update public.beneficiaries
       set wallet_balance = 0
     where wallet_balance > 0
       and waqf_id = v_req.waqf_id;

    v_result := jsonb_build_object('settled_payouts', v_count);
  else
    raise exception 'نوع طلب غير معروف: %', v_req.type;
  end if;

  update public.approval_requests
     set status = 'executed',
         executed_by = auth.uid(),
         executed_at = now(),
         result = v_result
   where id = p_id;

  return v_result;
end;
$$ language plpgsql security definer;


-- >>>>>>>>>> 07_notification_reads.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V7
-- Notification read-state per user
-- كل مستخدم له حالة قراءة مستقلة لكل إشعار
-- ==========================================

create table if not exists public.notification_reads (
  user_id uuid references public.profiles(id) on delete cascade not null,
  ref_key text not null,               -- مثال: task:<uuid> | log:<uuid> | approval:<uuid>
  read_at timestamptz default now(),
  primary key (user_id, ref_key)
);

alter table public.notification_reads enable row level security;

-- كل مستخدم يدير حالة القراءة الخاصة به فقط
create policy "reads select" on public.notification_reads for select
  using (auth.uid() = user_id);
create policy "reads insert" on public.notification_reads for insert
  with check (auth.uid() = user_id);
create policy "reads delete" on public.notification_reads for delete
  using (auth.uid() = user_id);


-- >>>>>>>>>> 08_erp_modules.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V8
-- ERP modules: Waqifs, Meetings, Decisions (Governance),
-- Investments, Contracts, Budgets, Consultations, Listing Requests
-- دمج وحدات المواصفات (MPS) ببيانات حقيقية
-- ==========================================

-- 1) الواقفون (مؤسسو الوقف)
create table if not exists public.waqifs (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  name text not null,
  nationality text,
  national_id text,
  birth_date date,
  relationship text,              -- صلته بالوقف
  founder_type text default 'individual',  -- individual | organization
  biography text,
  status text default 'active',   -- active | deceased
  created_at timestamptz default now()
);

-- 2) اجتماعات مجالس النظارة واللجان
create table if not exists public.meetings (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  title text not null,
  committee text,                 -- اللجنة / المجلس
  meeting_date date not null,
  quorum_pct int,                 -- معدل التصويت/النصاب %
  status text default 'scheduled',-- scheduled | in_voting | documented
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz default now()
);

-- 3) سجل القرارات (الحوكمة)
create table if not exists public.decisions (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  meeting_id uuid references public.meetings(id) on delete set null,
  title text not null,
  type text default 'other',      -- asset_sale | budget | distribution | appointment | policy | other
  description text,
  reason text,                    -- المبررات
  impact_analysis text,           -- تحليل الأثر
  status text default 'pending',  -- pending | approved | rejected
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  created_by uuid references public.profiles(id),
  created_at timestamptz default now()
);

-- 4) محافظ الاستثمار الوقفية
create table if not exists public.investments (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  name text not null,
  type text default 'fund',       -- fund | sukuk | stocks | deposit | other
  valuation numeric default 0,
  expected_return numeric,        -- % سنوي
  risk_level text default 'low',  -- low | medium | high
  status text default 'active',   -- active | exited | suspended
  created_at timestamptz default now()
);

-- 5) عقود الإيجار والاستثمار
create table if not exists public.contracts (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  counterparty text not null,     -- المستأجر / الطرف الثاني
  asset_id uuid references public.assets(id) on delete set null,
  start_date date,
  end_date date,
  annual_rent numeric default 0,
  status text default 'active',   -- active | expired | suspended
  created_at timestamptz default now()
);

-- 6) الميزانيات
create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  name text not null,
  allocated numeric default 0,
  period text,                    -- مثال: الربع الثالث 2026
  status text default 'active',   -- active | closed
  created_at timestamptz default now()
);

-- 7) طلبات الاستشارات (شرعية/قانونية/مالية/فنية)
create table if not exists public.consultations (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  expert_name text,
  topic text not null,
  type text default 'sharia',     -- sharia | legal | financial | technical
  status text default 'under_review', -- under_review | scheduled | resolved
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz default now()
);

-- 8) طلبات طرح الصكوك (وقف باي مشيد — Marketplace)
create table if not exists public.listing_requests (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade not null,
  asset_id uuid references public.assets(id) on delete set null,
  target_funding numeric,
  price_per_share numeric,
  shares_count int,
  status text default 'pending',  -- pending | approved | trading | rejected
  created_by uuid references public.profiles(id),
  created_at timestamptz default now()
);

-- ==========================================
-- RLS — نفس نمط النظام: مدير المنصة يرى الكل، وكل وقف يرى بياناته
-- ==========================================
alter table public.waqifs enable row level security;
alter table public.meetings enable row level security;
alter table public.decisions enable row level security;
alter table public.investments enable row level security;
alter table public.contracts enable row level security;
alter table public.budgets enable row level security;
alter table public.consultations enable row level security;
alter table public.listing_requests enable row level security;

-- ماكرو منطقي مكرر لكل جدول
-- read: platform admin أو صاحب الوقف
-- write: admin/supervisor
-- delete: admin فقط

create policy "waqifs read"   on public.waqifs for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "waqifs insert" on public.waqifs for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "waqifs update" on public.waqifs for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "waqifs delete" on public.waqifs for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

create policy "meetings read"   on public.meetings for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "meetings insert" on public.meetings for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "meetings update" on public.meetings for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "meetings delete" on public.meetings for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

create policy "decisions read"   on public.decisions for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "decisions insert" on public.decisions for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "decisions update" on public.decisions for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "decisions delete" on public.decisions for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

create policy "investments read"   on public.investments for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "investments insert" on public.investments for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "investments update" on public.investments for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "investments delete" on public.investments for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

create policy "contracts read"   on public.contracts for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "contracts insert" on public.contracts for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "contracts update" on public.contracts for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "contracts delete" on public.contracts for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

create policy "budgets read"   on public.budgets for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "budgets insert" on public.budgets for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "budgets update" on public.budgets for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "budgets delete" on public.budgets for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

create policy "consultations read"   on public.consultations for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "consultations insert" on public.consultations for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "consultations update" on public.consultations for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "consultations delete" on public.consultations for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));

create policy "listing read"   on public.listing_requests for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "listing insert" on public.listing_requests for insert with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "listing update" on public.listing_requests for update using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')));
create policy "listing delete" on public.listing_requests for delete using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin'));


-- >>>>>>>>>> 09_experts.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V9
-- Experts directory (platform-level) + seed
-- ==========================================

create table if not exists public.experts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  specialty text,
  type text default 'sharia',      -- sharia | legal | financial | technical
  rating numeric default 5.0,
  available boolean default true,
  bio text,
  created_at timestamptz default now()
);

alter table public.experts enable row level security;

-- كل مستخدم مسجل يقرأ الدليل؛ الإدارة لمدير المنصة فقط
create policy "experts read" on public.experts for select
  using (auth.uid() is not null);
create policy "experts write" on public.experts for insert
  with check (public.is_platform_admin());
create policy "experts update" on public.experts for update
  using (public.is_platform_admin());
create policy "experts delete" on public.experts for delete
  using (public.is_platform_admin());

insert into public.experts (name, specialty, type, rating, available, bio) values
  ('الشيخ د. عبدالرحمن المطلق', 'صياغة وتوثيق صكوك الأوقاف والوصايا', 'sharia', 4.9, true, 'خبرة 20 عاماً في الفقه المالي والأوقاف.'),
  ('المستشار القانوني أحمد السديري', 'حوكمة مجالس النظارة واللوائح التشغيلية', 'legal', 4.8, true, 'مستشار قانوني معتمد لدى الهيئة العامة للأوقاف.'),
  ('د. سارة العتيبي', 'الاستثمار الوقفي وإدارة المحافظ المتوافقة مع الشريعة', 'financial', 4.9, true, 'دكتوراه في التمويل الإسلامي.'),
  ('المهندس خالد الغامدي', 'التقييم الفني العقاري وإدارة المشاريع الإنشائية', 'technical', 4.7, false, 'مقيّم عقاري معتمد (تقييم).')
on conflict do nothing;


-- >>>>>>>>>> 10_public_listings.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V10
-- Public marketplace feed for وقف مَشيد (waqf-by-masheed /explore)
-- ==========================================

-- Only listings the System has approved for the market, and only the fields the
-- investment platform shows. The view runs with its owner's rights on purpose:
-- visitors are not members of any waqf, so the listing_requests RLS would hide
-- everything from them.
create or replace view public.public_listings as
select
  l.id,
  l.target_funding,
  l.price_per_share,
  l.shares_count,
  l.status,
  a.name            as asset_name,
  a.category::text  as asset_category,
  w.name            as waqf_name,
  l.created_at
from public.listing_requests l
join public.waqfs w on w.id = l.waqf_id
left join public.assets a on a.id = l.asset_id
where l.status in ('approved', 'trading');

revoke all on public.public_listings from public;
grant select on public.public_listings to anon, authenticated;

-- >>>>>>>>>> 11_contact_requests.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V11
-- Contact form on masheedwaqf.com
-- ==========================================

create table if not exists public.contact_requests (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 120),
  phone text not null check (phone ~ '^\+?[0-9]{9,15}$'),
  organization text not null check (char_length(organization) between 2 and 160),
  email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  message text not null check (char_length(message) between 5 and 4000),
  status text not null default 'new',  -- new | contacted | closed
  created_at timestamptz default now()
);

alter table public.contact_requests enable row level security;

-- Anyone can send the form; nobody but the platform admin can read it back
create policy "contact insert" on public.contact_requests for insert
  to anon, authenticated
  with check (status = 'new');
create policy "contact read" on public.contact_requests for select
  using (public.is_platform_admin());
create policy "contact update" on public.contact_requests for update
  using (public.is_platform_admin());

grant insert on public.contact_requests to anon, authenticated;

-- >>>>>>>>>> 12_system_site_requests.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V12
-- System website (system.masheedwaqf.com): contact topics + service requests
-- ==========================================

-- Contact form now runs on two sites; record which one and the chosen topic
alter table public.contact_requests add column if not exists topic text check (topic is null or char_length(topic) <= 80);
alter table public.contact_requests add column if not exists source text not null default 'gateway' check (source in ('gateway', 'system'));

-- Orders for fixed-price services and quote requests for scoped services.
-- Payment is not taken on the website: the team confirms the order and follows up.
create table if not exists public.service_requests (
  id uuid primary key default gen_random_uuid(),
  service_id text not null check (char_length(service_id) between 1 and 40),
  service_title text not null check (char_length(service_title) <= 160),
  kind text not null check (kind in ('direct', 'request')),
  quantity int not null default 1 check (quantity between 1 and 20),
  unit_price numeric check (unit_price is null or unit_price >= 0),
  name text not null check (char_length(name) between 2 and 120),
  phone text not null check (phone ~ '^\+?[0-9]{9,15}$'),
  organization text not null check (char_length(organization) between 2 and 160),
  email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  waqf_size text check (waqf_size is null or char_length(waqf_size) <= 60),
  details text check (details is null or char_length(details) <= 4000),
  status text not null default 'new',  -- new | contacted | quoted | paid | in_progress | done | cancelled
  created_at timestamptz default now()
);

alter table public.service_requests enable row level security;

-- Anyone can place a request; only the platform admin reads and manages them
create policy "service req insert" on public.service_requests for insert
  to anon, authenticated
  with check (status = 'new');
create policy "service req read" on public.service_requests for select
  using (public.is_platform_admin());
create policy "service req update" on public.service_requests for update
  using (public.is_platform_admin());

grant insert on public.service_requests to anon, authenticated;

-- >>>>>>>>>> 13_investment_interests.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V13
-- Waqf by Masheed (investment.masheedwaqf.com): register-interest requests
-- ==========================================

-- No money moves on the website. A visitor registers interest in a listed
-- opportunity (or in future opportunities, listing_id null) and the team follows up.
create table if not exists public.investment_interests (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid references public.listing_requests(id) on delete set null,
  listing_title text check (listing_title is null or char_length(listing_title) <= 200),
  amount numeric check (amount is null or (amount > 0 and amount <= 100000000)),
  investor_type text not null default 'individual' check (investor_type in ('individual', 'entity', 'waqf')),
  name text not null check (char_length(name) between 2 and 120),
  phone text not null check (phone ~ '^\+?[0-9]{9,15}$'),
  email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  message text check (message is null or char_length(message) <= 4000),
  status text not null default 'new',  -- new | contacted | closed
  created_at timestamptz default now()
);

alter table public.investment_interests enable row level security;

-- Anyone can register interest; only the platform admin reads and manages them
create policy "interest insert" on public.investment_interests for insert
  to anon, authenticated
  with check (status = 'new');
create policy "interest read" on public.investment_interests for select
  using (public.is_platform_admin());
create policy "interest update" on public.investment_interests for update
  using (public.is_platform_admin());

grant insert on public.investment_interests to anon, authenticated;


-- >>>>>>>>>> 14_platform_flow.sql
-- ==========================================
-- MASHEED ERP – MIGRATION V14
-- Platform flow: accounts + 15-day trial, onboarding, services catalog, packages,
-- Moyasar payments, consultant booking (Zego meetings), investment applications.
-- Also closes the profile hole that let a user edit their own role / platform-admin flag.
-- ==========================================

-- 0) Helpers are security definer so policies that call them don't recurse into RLS
create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_platform_admin from public.profiles where id = auth.uid()), false)
$$;

-- 1) ACCOUNTS — the customer (organization or waqf) that signs up, holds the trial and packages
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 160),
  phone text check (phone is null or phone ~ '^\+?[0-9]{9,15}$'),
  owner_id uuid references auth.users on delete set null,
  has_waqf boolean,                      -- null until the first-login question is answered
  trial_ends_at timestamptz not null default now() + interval '15 days',
  created_at timestamptz default now()
);

alter table public.profiles add column if not exists account_id uuid references public.accounts(id) on delete set null;
alter table public.waqfs add column if not exists account_id uuid references public.accounts(id) on delete set null;
alter table public.waqfs add column if not exists holding_type text check (holding_type is null or char_length(holding_type) <= 60);
alter table public.waqfs add column if not exists assets_range text check (assets_range is null or char_length(assets_range) <= 60);

-- Existing waqfs get an account each, so current users keep working
do $$
declare w record; acc uuid;
begin
  for w in select id, name from public.waqfs where account_id is null loop
    insert into public.accounts (name, has_waqf)
    values (left(case when char_length(coalesce(w.name, '')) >= 2 then w.name else 'وقف' end, 160), true)
    returning id into acc;
    update public.waqfs set account_id = acc where id = w.id;
    update public.profiles set account_id = acc where waqf_id = w.id and account_id is null;
  end loop;
end $$;

create or replace function public.get_user_account_id()
returns uuid language sql stable security definer set search_path = public as $$
  select account_id from public.profiles where id = auth.uid()
$$;

alter table public.accounts enable row level security;
create policy "accounts read" on public.accounts for select
  using (public.is_platform_admin() or id = public.get_user_account_id());
create policy "accounts update" on public.accounts for update
  using (public.is_platform_admin() or id = public.get_user_account_id());
-- Users may rename their account or change its phone; trial, owner and onboarding stay server-side
revoke all on public.accounts from anon, authenticated;
grant select on public.accounts to authenticated;
grant update (name, phone) on public.accounts to authenticated;

-- 2) PROFILES / WAQFS — tighten write access
drop policy if exists "Users can update own profile" on public.profiles;
drop policy if exists "Waqf access: Profiles" on public.profiles;
drop policy if exists "Users can view their own profile" on public.profiles;
create policy "profiles read" on public.profiles for select
  using (id = auth.uid() or public.is_platform_admin() or (waqf_id is not null and waqf_id = public.get_user_waqf_id()));
create policy "profiles update" on public.profiles for update
  using (id = auth.uid() or public.is_platform_admin());
-- Only the display name is user-editable; role, waqf, account and platform-admin are not
revoke insert, update, delete on public.profiles from anon, authenticated;
grant update (full_name) on public.profiles to authenticated;

drop policy if exists "Users can create a Waqf" on public.waqfs;
drop policy if exists "waqfs update" on public.waqfs;
create policy "waqfs update" on public.waqfs for update
  using (public.is_platform_admin() or (id = public.get_user_waqf_id() and public.my_role() = 'admin'));
revoke insert, update, delete on public.waqfs from anon, authenticated;
grant update (name, description, registration_number, total_shares, holding_type, assets_range) on public.waqfs to authenticated;

-- 3) SIGNUP — the new register form sends account_name + phone; invite flow unchanged
create or replace function public.handle_new_user()
returns trigger as $$
declare
  new_waqf_id uuid;
  new_acc uuid;
  waqf_name_text text;
  acc_name text;
  acc_phone text;
  invite_waqf uuid;
  req_role text;
begin
  waqf_name_text := new.raw_user_meta_data->>'waqf_name';
  acc_name := nullif(trim(new.raw_user_meta_data->>'account_name'), '');
  acc_phone := new.raw_user_meta_data->>'phone';
  invite_waqf := nullif(new.raw_user_meta_data->>'invite_waqf_id', '')::uuid;
  req_role := new.raw_user_meta_data->>'role';

  if invite_waqf is not null and exists (select 1 from public.waqfs where id = invite_waqf) then
    insert into public.profiles (id, full_name, waqf_id, account_id, role)
    values (
      new.id,
      new.raw_user_meta_data->>'full_name',
      invite_waqf,
      (select account_id from public.waqfs where id = invite_waqf),
      case
        when req_role in ('supervisor','auditor','viewer') then req_role::public.user_role
        else 'viewer'::public.user_role
      end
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

-- 4) ONBOARDING — "do you have a waqf?" Yes creates the waqf; No can add one later
create or replace function public.complete_onboarding(
  p_has_waqf boolean,
  p_name text default null,
  p_holding_type text default null,
  p_assets_range text default null,
  p_registration text default null,
  p_description text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  acc uuid := public.get_user_account_id();
  wid uuid;
begin
  if acc is null then raise exception 'no_account'; end if;
  if not p_has_waqf then
    update public.accounts set has_waqf = coalesce(has_waqf, false) where id = acc;
    return null;
  end if;
  if (select waqf_id from public.profiles where id = auth.uid()) is not null then
    raise exception 'waqf_exists';
  end if;
  if char_length(coalesce(trim(p_name), '')) < 2 or char_length(p_name) > 160 then
    raise exception 'invalid_name';
  end if;
  insert into public.waqfs (name, account_id, holding_type, assets_range, registration_number, description)
  values (trim(p_name), acc, left(p_holding_type, 60), left(p_assets_range, 60),
          nullif(trim(left(p_registration, 60)), ''), nullif(trim(left(p_description, 2000)), ''))
  returning id into wid;
  update public.profiles set waqf_id = wid, role = 'admin' where id = auth.uid();
  update public.accounts set has_waqf = true where id = acc;
  return wid;
end;
$$;
revoke all on function public.complete_onboarding(boolean, text, text, text, text, text) from public, anon;
grant execute on function public.complete_onboarding(boolean, text, text, text, text, text) to authenticated;

-- 5) CATALOG — packages and services (admin-editable later; prices are VAT-inclusive SAR)
create table if not exists public.packages (
  id text primary key check (id ~ '^[a-z0-9_-]{2,40}$'),
  name text not null,
  users_label text,
  max_users int check (max_users is null or max_users > 0),   -- null = unlimited
  price numeric not null check (price >= 0),                   -- per year
  tier int not null check (tier between 1 and 9),              -- feature access is by tier
  free_sessions int not null default 0 check (free_sessions >= 0),
  features text[] not null default '{}',
  best boolean not null default false,
  sort int not null default 0,
  active boolean not null default true
);

create table if not exists public.services (
  id text primary key check (id ~ '^[a-z0-9_-]{2,40}$'),
  title text not null,
  subtitle text,
  description text,
  includes text[] not null default '{}',
  price_label text,
  pricing text not null check (pricing in ('quote', 'fixed', 'booking')),
  price numeric check (price is null or price >= 0),
  package_id text references public.packages(id),   -- a fixed service that also opens a package
  package_months int check (package_months is null or package_months between 1 and 36),
  icon text,
  sort int not null default 0,
  active boolean not null default true,
  check (pricing = 'quote' or price is not null)
);

insert into public.packages (id, name, users_label, max_users, price, tier, free_sessions, best, sort, features) values
  ('basic', 'الأساسية', 'من 1 إلى 3 مستخدمين', 3, 5900, 1, 0, false, 1,
    array['إدارة بيانات وأصول الوقف','المستفيدون والالتزامات','الإدارة المالية والتوزيعات','العقود والوثائق والحوكمة','سجل تتبع كامل للإجراءات','تقارير قابلة للتصدير']),
  ('advanced', 'المتقدمة', 'من 1 إلى 7 مستخدمين', 7, 12900, 2, 2, true, 2,
    array['كل مزايا الأساسية','المساعد الذكي بحد استخدام','جلستان استشاريتان مجانيتان','إشعارات المستفيدين عند التوزيع','استجابة خلال 4 ساعات عمل']),
  ('extended', 'الموسعة', 'بلا حد للمستخدمين أو المستفيدين', null, 19900, 3, 4, false, 3,
    array['كل مزايا المتقدمة','مساعد ذكي بحد استخدام أعلى','أربع جلسات استشارية مجانية','إعداد الحساب وإدخال البيانات الأولية','جلسات تدريب مباشرة'])
on conflict (id) do nothing;

insert into public.services (id, title, subtitle, description, includes, price_label, pricing, price, package_id, package_months, icon, sort) values
  ('establish', 'التأسيس', 'وقف جديد بخطوات واضحة',
    'نرافقك في تأسيس وقفك من دراسة المشروع وصياغة الوثيقة إلى توثيقه وتسجيله لدى الجهات المختصة.',
    array['قبل التأسيس: دراسة المشروع والأنظمة وصياغة الوثيقة وتجهيز المستندات','التأسيس: توثيق الوقف وتسجيله لدى الجهات المختصة','بالتعاون مع شريك قانوني مرخص، ويشمل تأسيس الوقف النقدي'],
    'السعر: حسب حالتك', 'quote', null, null, null, 'layers', 1),
  ('evaluation', 'التقييم', 'تقييم الأداء المالي والتشغيلي',
    'تقييم شامل لوضع الجهة المالي والتشغيلي يحدد نقاط التحسين وفرص التطوير.',
    array['تحليل الوضع المالي والتشغيلي للجهة','تحديد نقاط التحسين','تحديد فرص التطوير'],
    'السعر: حسب حالتك', 'quote', null, null, null, 'report', 2),
  ('consulting', 'الاستشارات', 'رأي متخصص قبل القرار',
    'جلسة مرئية مدتها 30 دقيقة مع مستشار متخصص، تحجز موعدها من داخل المنصة.',
    array['استشارة مالية','استشارة شرعية','استشارة قانونية، بالتعاون مع شريك قانوني مرخص'],
    '199 ريال للجلسة (30 دقيقة)', 'booking', 199, null, null, 'message', 3),
  ('followup', 'المتابعة التنفيذية', 'متابعة خطة العمل طوال العام',
    'متابعة تنفيذ خطة العمل مع فريق الجهة على مدار عام كامل، مع اشتراك في إحدى باقات النظام.',
    array['تقييم أولي وخطة متابعة وتحديد الأولويات','متابعة التنفيذ مع فريق الجهة، وأربعة اجتماعات وأربعة تقارير ربع سنوية','تشمل اشتراكًا في إحدى الباقات'],
    '55,000 ريال سنويًا (شامل الضريبة)', 'fixed', 55000, 'advanced', 12, 'trendingUp', 4)
on conflict (id) do nothing;

alter table public.packages enable row level security;
alter table public.services enable row level security;
create policy "packages read" on public.packages for select using (active or public.is_platform_admin());
create policy "packages admin" on public.packages for all using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "services read" on public.services for select using (active or public.is_platform_admin());
create policy "services admin" on public.services for all using (public.is_platform_admin()) with check (public.is_platform_admin());
grant select on public.packages, public.services to anon, authenticated;
grant insert, update, delete on public.packages, public.services to authenticated;

-- 6) SUBSCRIPTIONS — written by the server after a verified payment, or by the admin
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  package_id text not null references public.packages(id),
  source text not null check (source in ('purchase', 'service', 'admin')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  payment_id uuid,
  created_at timestamptz default now(),
  check (ends_at > starts_at)
);
create index if not exists subscriptions_account on public.subscriptions(account_id, ends_at);
alter table public.subscriptions enable row level security;
create policy "subs read" on public.subscriptions for select
  using (public.is_platform_admin() or account_id = public.get_user_account_id());
create policy "subs admin" on public.subscriptions for all
  using (public.is_platform_admin()) with check (public.is_platform_admin());
revoke all on public.subscriptions from anon;
grant select, insert, update, delete on public.subscriptions to authenticated;

-- 7) PAYMENTS — one row per Moyasar checkout; only the server writes (after verifying with Moyasar)
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  purpose text not null check (purpose in ('service', 'package', 'booking')),
  ref_id text not null,                  -- service_requests.id | packages.id | bookings.id
  amount_halalas int not null check (amount_halalas >= 100),
  description text not null,
  status text not null default 'initiated' check (status in ('initiated', 'paid', 'failed')),
  moyasar_id text unique,
  created_by uuid references auth.users on delete set null,
  created_at timestamptz default now(),
  paid_at timestamptz
);
create index if not exists payments_account on public.payments(account_id, created_at desc);
alter table public.payments enable row level security;
create policy "payments read" on public.payments for select
  using (public.is_platform_admin() or account_id = public.get_user_account_id());
revoke all on public.payments from anon, authenticated;
grant select on public.payments to authenticated;

-- 8) SERVICE REQUESTS — the same table serves the website form and in-platform requests
alter table public.service_requests add column if not exists account_id uuid references public.accounts(id) on delete set null;
alter table public.service_requests add column if not exists org_type text check (org_type is null or char_length(org_type) <= 60);
alter table public.service_requests add column if not exists holding_type text check (holding_type is null or char_length(holding_type) <= 60);
alter table public.service_requests add column if not exists consult_type text check (consult_type is null or char_length(consult_type) <= 60);
alter table public.service_requests add column if not exists preferred_time text check (preferred_time is null or char_length(preferred_time) <= 120);
alter table public.service_requests add column if not exists quote_amount numeric check (quote_amount is null or quote_amount >= 1);
alter table public.service_requests add column if not exists quote_note text check (quote_note is null or char_length(quote_note) <= 4000);
alter table public.service_requests add column if not exists quoted_at timestamptz;
alter table public.service_requests add column if not exists paid_at timestamptz;
alter table public.service_requests add column if not exists created_by uuid references auth.users on delete set null default auth.uid();
create index if not exists service_requests_account on public.service_requests(account_id, created_at desc);

drop policy if exists "service req insert" on public.service_requests;
create policy "service req insert" on public.service_requests for insert
  to anon, authenticated
  with check (
    status = 'new' and quote_amount is null and quoted_at is null and paid_at is null
    and (account_id is null or account_id = public.get_user_account_id())
  );
drop policy if exists "service req read" on public.service_requests;
create policy "service req read" on public.service_requests for select
  using (public.is_platform_admin() or (account_id is not null and account_id = public.get_user_account_id()));
grant select on public.service_requests to authenticated;

-- 9) CONSULTANTS — per-consultant weekly availability (default Sun–Thu 09:00–17:00 Riyadh)
alter table public.experts add column if not exists slot_minutes int not null default 30 check (slot_minutes between 15 and 120);

create table if not exists public.expert_availability (
  id uuid primary key default gen_random_uuid(),
  expert_id uuid not null references public.experts(id) on delete cascade,
  weekday int not null check (weekday between 0 and 6),   -- 0 = Sunday … 6 = Saturday
  start_time time not null,
  end_time time not null,
  check (end_time > start_time)
);
create index if not exists expert_availability_expert on public.expert_availability(expert_id, weekday);

insert into public.expert_availability (expert_id, weekday, start_time, end_time)
select e.id, d, '09:00', '17:00' from public.experts e cross join generate_series(0, 4) d
where not exists (select 1 from public.expert_availability a where a.expert_id = e.id);

create or replace function public.expert_default_availability()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.expert_availability (expert_id, weekday, start_time, end_time)
  select new.id, d, '09:00', '17:00' from generate_series(0, 4) d;
  return new;
end;
$$;
drop trigger if exists expert_default_availability on public.experts;
create trigger expert_default_availability after insert on public.experts
  for each row execute procedure public.expert_default_availability();

alter table public.expert_availability enable row level security;
create policy "availability read" on public.expert_availability for select using (auth.uid() is not null);
create policy "availability admin" on public.expert_availability for all
  using (public.is_platform_admin()) with check (public.is_platform_admin());
grant select, insert, update, delete on public.expert_availability to authenticated;

-- 10) BOOKINGS — a 30-minute slot with one consultant; held 15 minutes while the user pays
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  expert_id uuid not null references public.experts(id) on delete restrict,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  topic text check (topic is null or char_length(topic) <= 1000),
  status text not null default 'pending_payment' check (status in ('pending_payment', 'confirmed', 'cancelled', 'done')),
  hold_until timestamptz,
  paid_via text check (paid_via is null or paid_via in ('payment', 'package', 'admin')),
  room_code text unique check (room_code is null or room_code ~ '^[a-f0-9]{32}$'),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz default now(),
  check (ends_at > starts_at)
);
create unique index if not exists bookings_slot_taken on public.bookings(expert_id, starts_at)
  where status in ('pending_payment', 'confirmed');
create index if not exists bookings_account on public.bookings(account_id, starts_at desc);

alter table public.bookings enable row level security;
create policy "bookings read" on public.bookings for select
  using (public.is_platform_admin() or account_id = public.get_user_account_id());
create policy "bookings admin" on public.bookings for update
  using (public.is_platform_admin());
revoke all on public.bookings from anon, authenticated;
grant select, update on public.bookings to authenticated;

-- Busy slots of one consultant (no details of who booked)
create or replace function public.expert_busy_slots(p_expert uuid, p_from timestamptz, p_to timestamptz)
returns setof timestamptz language sql stable security definer set search_path = public as $$
  select starts_at from public.bookings
  where expert_id = p_expert and starts_at >= p_from and starts_at < p_to
    and (status = 'confirmed' or (status = 'pending_payment' and hold_until > now()))
$$;
revoke all on function public.expert_busy_slots(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.expert_busy_slots(uuid, timestamptz, timestamptz) to authenticated;

-- Book a slot. Uses a free package session when one is left; otherwise holds it for payment.
create or replace function public.book_consultation(p_expert uuid, p_starts timestamptz, p_topic text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  acc uuid := public.get_user_account_id();
  ex record;
  loc timestamp;
  free_left int;
  bid uuid;
begin
  if acc is null then raise exception 'no_account'; end if;
  select id, available, slot_minutes into ex from public.experts where id = p_expert;
  if ex.id is null or not ex.available then raise exception 'expert_unavailable'; end if;
  if p_starts < now() + interval '1 hour' or p_starts > now() + interval '60 days' then
    raise exception 'slot_out_of_range';
  end if;
  loc := p_starts at time zone 'Asia/Riyadh';
  if extract(second from loc) <> 0 or (extract(hour from loc) * 60 + extract(minute from loc))::int % ex.slot_minutes <> 0 then
    raise exception 'slot_invalid';
  end if;
  if not exists (
    select 1 from public.expert_availability a
    where a.expert_id = p_expert and a.weekday = extract(dow from loc)::int
      and loc::time >= a.start_time and (loc + make_interval(mins => ex.slot_minutes))::time <= a.end_time
      and (loc + make_interval(mins => ex.slot_minutes))::time > a.start_time
  ) then
    raise exception 'slot_invalid';
  end if;

  -- Release this slot if an earlier hold on it expired unpaid
  update public.bookings set status = 'cancelled'
  where expert_id = p_expert and starts_at = p_starts and status = 'pending_payment' and hold_until <= now();

  -- Free sessions from the best active package, minus those already used in its period
  select coalesce(max(p.free_sessions - (
           select count(*) from public.bookings b
           where b.account_id = acc and b.paid_via = 'package' and b.status <> 'cancelled'
             and b.created_at >= s.starts_at)), 0)
    into free_left
  from public.subscriptions s join public.packages p on p.id = s.package_id
  where s.account_id = acc and now() between s.starts_at and s.ends_at;

  begin
    if free_left > 0 then
      insert into public.bookings (account_id, expert_id, starts_at, ends_at, topic, status, paid_via, room_code, created_by)
      values (acc, p_expert, p_starts, p_starts + make_interval(mins => ex.slot_minutes), nullif(trim(left(p_topic, 1000)), ''),
              'confirmed', 'package', replace(gen_random_uuid()::text, '-', ''), auth.uid())
      returning id into bid;
    else
      insert into public.bookings (account_id, expert_id, starts_at, ends_at, topic, status, hold_until, created_by)
      values (acc, p_expert, p_starts, p_starts + make_interval(mins => ex.slot_minutes), nullif(trim(left(p_topic, 1000)), ''),
              'pending_payment', now() + interval '15 minutes', auth.uid())
      returning id into bid;
    end if;
  exception when unique_violation then
    raise exception 'slot_taken';
  end;
  return bid;
end;
$$;
revoke all on function public.book_consultation(uuid, timestamptz, text) from public, anon;
grant execute on function public.book_consultation(uuid, timestamptz, text) to authenticated;

-- 11) INVESTMENT PLATFORM APPLICATIONS — extend listing_requests; reviewed by the admin
alter table public.listing_requests add column if not exists title text check (title is null or char_length(title) <= 160);
alter table public.listing_requests add column if not exists category text check (category is null or category in ('real_estate', 'agricultural', 'education', 'health', 'investment', 'other'));
alter table public.listing_requests add column if not exists description text check (description is null or char_length(description) <= 6000);
alter table public.listing_requests add column if not exists city text check (city is null or char_length(city) <= 80);
alter table public.listing_requests add column if not exists expected_return text check (expected_return is null or char_length(expected_return) <= 80);
alter table public.listing_requests add column if not exists duration_months int check (duration_months is null or duration_months between 1 and 600);
alter table public.listing_requests add column if not exists contact_name text check (contact_name is null or char_length(contact_name) <= 120);
alter table public.listing_requests add column if not exists contact_phone text check (contact_phone is null or contact_phone ~ '^\+?[0-9]{9,15}$');
alter table public.listing_requests add column if not exists documents text[] not null default '{}';
alter table public.listing_requests add column if not exists review_note text check (review_note is null or char_length(review_note) <= 4000);
alter table public.listing_requests add column if not exists reviewed_at timestamptz;

-- Waqf members may submit (pending) and edit only while pending; approval is the admin's
drop policy if exists "listing insert" on public.listing_requests;
drop policy if exists "listing update" on public.listing_requests;
drop policy if exists "listing delete" on public.listing_requests;
create policy "listing insert" on public.listing_requests for insert with check (
  public.is_platform_admin()
  or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor')
      and status = 'pending' and review_note is null and reviewed_at is null));
create policy "listing update" on public.listing_requests for update
  using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin','supervisor') and status = 'pending'))
  with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and status = 'pending' and review_note is null and reviewed_at is null));
create policy "listing delete" on public.listing_requests for delete
  using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() = 'admin' and status = 'pending'));

-- The investment site now shows the application's own title, category and terms
create or replace view public.public_listings as
select
  l.id,
  l.target_funding,
  l.price_per_share,
  l.shares_count,
  l.status,
  a.name            as asset_name,
  a.category::text  as asset_category,
  w.name            as waqf_name,
  l.created_at,
  l.title,
  l.category,
  l.description,
  l.city,
  l.expected_return,
  l.duration_months
from public.listing_requests l
join public.waqfs w on w.id = l.waqf_id
left join public.assets a on a.id = l.asset_id
where l.status in ('approved', 'trading');

revoke all on public.public_listings from public;
grant select on public.public_listings to anon, authenticated;

-- Application documents: private bucket, one folder per waqf
insert into storage.buckets (id, name, public, file_size_limit)
values ('listing-docs', 'listing-docs', false, 10485760)
on conflict (id) do nothing;

drop policy if exists "listing docs read" on storage.objects;
drop policy if exists "listing docs insert" on storage.objects;
drop policy if exists "listing docs delete" on storage.objects;
create policy "listing docs read" on storage.objects for select to authenticated
  using (bucket_id = 'listing-docs' and (public.is_platform_admin() or (storage.foldername(name))[1] = public.get_user_waqf_id()::text));
create policy "listing docs insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'listing-docs' and (storage.foldername(name))[1] = public.get_user_waqf_id()::text
              and public.my_role() in ('admin','supervisor'));
create policy "listing docs delete" on storage.objects for delete to authenticated
  using (bucket_id = 'listing-docs' and (public.is_platform_admin() or ((storage.foldername(name))[1] = public.get_user_waqf_id()::text and public.my_role() = 'admin')));

-- 12) ACCESS — one call for the app's gate: onboarding state, waqf, trial and best active package
create or replace function public.my_access()
returns table (
  account_id uuid, has_waqf boolean, waqf_id uuid, is_admin boolean,
  trial_ends_at timestamptz, tier int, package_id text, package_ends_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select p.account_id, a.has_waqf, p.waqf_id, coalesce(p.is_platform_admin, false), a.trial_ends_at,
         s.tier, s.package_id, s.ends_at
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

-- ============================================================
-- 15: restore the distribution engine used by execute_approval
-- execute_approval (06) calls distribute_yield(amount, waqf_id), but only the
-- one-argument version was ever created (03) and 05 dropped it, so every
-- approved distribution failed on execute.
-- Run on the Masheed project only.
-- ============================================================

drop function if exists public.distribute_yield(numeric, uuid);

create function public.distribute_yield(p_amount numeric, p_waqf_id uuid)
returns uuid as $$
declare
  v_total_shares numeric;
  v_available numeric;
  v_dist_id uuid;
  b record;
  v_payout numeric;
begin
  -- Permission and waqf checks happen in execute_approval, the only caller.
  if p_waqf_id is null then
    raise exception 'لم يُحدَّد الوقف';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'المبلغ يجب أن يكون أكبر من صفر';
  end if;

  -- Available yield = income (Ri'a) - previous distributions
  select coalesce(sum(amount) filter (where type = 'income' and is_yield), 0)
       - coalesce(sum(amount) filter (where type = 'distribution'), 0)
    into v_available
    from public.transactions
   where waqf_id = p_waqf_id;

  if p_amount > v_available then
    raise exception 'المبلغ يتجاوز الريع المتاح للتوزيع (% ر.س)', v_available;
  end if;

  select total_shares into v_total_shares from public.waqfs where id = p_waqf_id;
  if coalesce(v_total_shares, 0) <= 0 then
    raise exception 'الوقف بدون أسهم (total_shares = 0)';
  end if;

  insert into public.distributions (waqf_id, total_amount, status)
  values (p_waqf_id, p_amount, 'pending')
  returning id into v_dist_id;

  for b in
    select id, shares_owned from public.beneficiaries
    where waqf_id = p_waqf_id and status = 'active' and shares_owned > 0
  loop
    v_payout := round((b.shares_owned / v_total_shares) * p_amount, 2);
    insert into public.distribution_payouts (distribution_id, beneficiary_id, amount, shares_at_time)
    values (v_dist_id, b.id, v_payout, b.shares_owned);
    update public.beneficiaries
       set wallet_balance = wallet_balance + v_payout
     where id = b.id;
  end loop;

  -- Ledger entry so the distribution appears in finance & dashboard totals
  insert into public.transactions (waqf_id, amount, type, category, is_yield, description, reference_no)
  values (p_waqf_id, p_amount, 'distribution', 'distribution', false,
          'توزيع ريع آلي على المستفيدين حسب الأسهم', 'DIST-' || v_dist_id::text);

  update public.distributions set status = 'completed' where id = v_dist_id;
  return v_dist_id;
end;
$$ language plpgsql security definer set search_path = public;

-- Not callable from the API: a direct call would skip maker-checker approval.
-- execute_approval runs as the function owner, so it can still call it.
revoke all on function public.distribute_yield(numeric, uuid) from public, anon, authenticated;

-- ============================================================
-- 16: consultation requests go to the Masheed admin, who assigns the consultant
-- The client picks the consultation type, a 30-minute slot and describes the request;
-- the booking is created without a consultant and the platform admin assigns one.
-- A slot is open while fewer active bookings overlap it than consultants are available then.
-- Run on the Masheed project only.
-- ============================================================

alter table public.bookings alter column expert_id drop not null;
alter table public.bookings add column if not exists consult_type text
  check (consult_type is null or consult_type in ('financial', 'sharia', 'legal'));
alter table public.bookings add column if not exists assigned_at timestamptz;
alter table public.bookings add column if not exists assigned_by uuid references auth.users on delete set null;

-- Existing bookings keep their consultant; record the type they were booked under
update public.bookings b set consult_type = e.type, assigned_at = coalesce(b.assigned_at, b.created_at)
from public.experts e
where e.id = b.expert_id and b.consult_type is null and e.type in ('financial', 'sharia', 'legal');

create index if not exists bookings_open_requests on public.bookings(starts_at) where expert_id is null;

-- Open 30-minute slots between two instants, with no details of who booked
create or replace function public.consult_open_slots(p_from timestamptz, p_to timestamptz)
returns setof timestamptz language sql stable security definer set search_path = public as $$
  with grid as (
    select g as t
    from generate_series(
      date_trunc('hour', greatest(p_from, now() + interval '1 hour')) ,
      least(p_to, now() + interval '60 days'),
      interval '30 minutes') g
    where g >= now() + interval '1 hour'
  )
  select t from grid
  where (
    select count(*) from public.experts e
    where e.available and exists (
      select 1 from public.expert_availability a
      where a.expert_id = e.id and a.weekday = extract(dow from t at time zone 'Asia/Riyadh')::int
        and (t at time zone 'Asia/Riyadh')::time >= a.start_time
        and ((t + interval '30 minutes') at time zone 'Asia/Riyadh')::time <= a.end_time
        and ((t + interval '30 minutes') at time zone 'Asia/Riyadh')::time > a.start_time)
  ) > (
    select count(*) from public.bookings b
    where b.starts_at < t + interval '30 minutes' and b.ends_at > t
      and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.hold_until > now()))
  )
  order by t
$$;
revoke all on function public.consult_open_slots(timestamptz, timestamptz) from public, anon;
grant execute on function public.consult_open_slots(timestamptz, timestamptz) to authenticated;

-- Send a consultation request. Uses a free package session when one is left; otherwise holds it for payment.
create or replace function public.request_consultation(p_type text, p_starts timestamptz, p_topic text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  acc uuid := public.get_user_account_id();
  topic text := nullif(trim(left(p_topic, 1000)), '');
  free_left int;
  bid uuid;
begin
  if acc is null then raise exception 'no_account'; end if;
  if p_type is null or p_type not in ('financial', 'sharia', 'legal') then raise exception 'type_invalid'; end if;
  if topic is null or char_length(topic) < 10 then raise exception 'topic_required'; end if;
  if p_starts < now() + interval '1 hour' or p_starts > now() + interval '60 days' then
    raise exception 'slot_out_of_range';
  end if;
  if extract(epoch from p_starts)::bigint % 1800 <> 0 then raise exception 'slot_invalid'; end if;

  -- One request at a time per slot, so two clients can't both take the last consultant
  perform pg_advisory_xact_lock(hashtext('consult_slot'), (extract(epoch from p_starts) / 1800)::int);

  -- Release holds on this slot that expired unpaid
  update public.bookings set status = 'cancelled'
  where starts_at = p_starts and status = 'pending_payment' and hold_until <= now();

  if not exists (select 1 from public.consult_open_slots(p_starts, p_starts + interval '1 minute') t where t = p_starts) then
    raise exception 'slot_taken';
  end if;

  -- Free sessions from the best active package, minus those already used in its period
  select coalesce(max(p.free_sessions - (
           select count(*) from public.bookings b
           where b.account_id = acc and b.paid_via = 'package' and b.status <> 'cancelled'
             and b.created_at >= s.starts_at)), 0)
    into free_left
  from public.subscriptions s join public.packages p on p.id = s.package_id
  where s.account_id = acc and now() between s.starts_at and s.ends_at;

  if free_left > 0 then
    insert into public.bookings (account_id, consult_type, starts_at, ends_at, topic, status, paid_via, room_code, created_by)
    values (acc, p_type, p_starts, p_starts + interval '30 minutes', topic,
            'confirmed', 'package', replace(gen_random_uuid()::text, '-', ''), auth.uid())
    returning id into bid;
  else
    insert into public.bookings (account_id, consult_type, starts_at, ends_at, topic, status, hold_until, created_by)
    values (acc, p_type, p_starts, p_starts + interval '30 minutes', topic,
            'pending_payment', now() + interval '15 minutes', auth.uid())
    returning id into bid;
  end if;
  return bid;
end;
$$;
revoke all on function public.request_consultation(text, timestamptz, text) from public, anon;
grant execute on function public.request_consultation(text, timestamptz, text) to authenticated;

-- Clients no longer choose a consultant themselves
revoke execute on function public.book_consultation(uuid, timestamptz, text) from authenticated;

-- Admin assigns (or reassigns) the consultant; refuses one who is unavailable or busy at that time
create or replace function public.assign_consultant(p_booking uuid, p_expert uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  bk record;
  loc timestamp;
begin
  if not public.is_platform_admin() then raise exception 'not_allowed'; end if;
  select id, starts_at, ends_at, status into bk from public.bookings where id = p_booking for update;
  if bk.id is null or bk.status not in ('pending_payment', 'confirmed') then raise exception 'booking_closed'; end if;
  if not exists (select 1 from public.experts where id = p_expert and available) then raise exception 'expert_unavailable'; end if;
  loc := bk.starts_at at time zone 'Asia/Riyadh';
  if not exists (
    select 1 from public.expert_availability a
    where a.expert_id = p_expert and a.weekday = extract(dow from loc)::int
      and loc::time >= a.start_time and (bk.ends_at at time zone 'Asia/Riyadh')::time <= a.end_time
  ) then
    raise exception 'expert_off_hours';
  end if;
  if exists (
    select 1 from public.bookings b
    where b.expert_id = p_expert and b.id <> bk.id
      and b.starts_at < bk.ends_at and b.ends_at > bk.starts_at
      and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.hold_until > now()))
  ) then
    raise exception 'expert_busy';
  end if;
  update public.bookings set expert_id = p_expert, assigned_at = now(), assigned_by = auth.uid() where id = bk.id;
end;
$$;
revoke all on function public.assign_consultant(uuid, uuid) from public, anon;
grant execute on function public.assign_consultant(uuid, uuid) to authenticated;

-- ============================================================
-- 17: invites are one-time codes issued by the waqf's admin
-- Until now the sign-up trigger trusted an invite_waqf_id sent with the sign-up
-- request, so anyone who knew a waqf's id could join it as a supervisor.
-- Now an admin creates an invite for one email; sign-up must present its code,
-- with that same email, before it expires, and the code works once.
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.waqf_invites (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254),
  role public.user_role not null check (role in ('supervisor', 'auditor', 'viewer')),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz,
  used_by uuid references auth.users on delete set null
);
create index if not exists waqf_invites_waqf on public.waqf_invites(waqf_id, created_at desc);

-- Only the functions below touch invites; nothing is readable from the API
alter table public.waqf_invites enable row level security;
revoke all on public.waqf_invites from anon, authenticated;

-- The waqf's admin (or a platform admin) issues an invite and gets its code back
create or replace function public.create_waqf_invite(p_waqf uuid, p_email text, p_role text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(p_email));
  v_code text;
begin
  if not (public.is_platform_admin()
          or exists (select 1 from public.profiles where id = auth.uid() and waqf_id = p_waqf and role = 'admin')) then
    raise exception 'not_allowed';
  end if;
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_invalid'; end if;
  if p_role not in ('supervisor', 'auditor', 'viewer') then raise exception 'role_invalid'; end if;
  insert into public.waqf_invites (waqf_id, email, role, created_by)
  values (p_waqf, v_email, p_role::public.user_role, auth.uid())
  returning code into v_code;
  return v_code;
end;
$$;
revoke all on function public.create_waqf_invite(uuid, text, text) from public, anon;
grant execute on function public.create_waqf_invite(uuid, text, text) to authenticated;

-- SIGN-UP — same as 14, except joining a waqf now needs a valid invite code
create or replace function public.handle_new_user()
returns trigger as $$
declare
  new_waqf_id uuid;
  new_acc uuid;
  waqf_name_text text;
  acc_name text;
  acc_phone text;
  invite_code text;
  inv record;
begin
  waqf_name_text := new.raw_user_meta_data->>'waqf_name';
  acc_name := nullif(trim(new.raw_user_meta_data->>'account_name'), '');
  acc_phone := new.raw_user_meta_data->>'phone';
  invite_code := nullif(trim(new.raw_user_meta_data->>'invite_code'), '');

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

-- ============================================================
-- 18: waqf profile — GAW registration, deed, size tier, nazirs, bank accounts
-- Gives the system the data the GAW rules are checked against:
--   R01/R02 registration and certificate dates, R04 bank account in the waqf's
--   name, R14/R15 nazir eligibility and court appointment. The size tier decides
--   which rules apply (large ≥ SAR 200m, medium 50–200m, small < 50m, direct use).
-- Also: audit rows now carry the changed row's waqf (not the editor's), and
-- budgets, investments, contracts and decisions are audited like the rest.
-- Run on the Masheed project only.
-- ============================================================

-- 1) Waqf profile fields
alter table public.waqfs add column if not exists size_tier text
  check (size_tier is null or size_tier in ('large', 'medium', 'small', 'direct_use'));
alter table public.waqfs add column if not exists deed_number text check (deed_number is null or char_length(deed_number) <= 60);
alter table public.waqfs add column if not exists deed_date date;
alter table public.waqfs add column if not exists deed_court text check (deed_court is null or char_length(deed_court) <= 120);
alter table public.waqfs add column if not exists gaw_registered_at date;
alter table public.waqfs add column if not exists gaw_certificate_expires date;
alter table public.waqfs add column if not exists purposes text check (purposes is null or char_length(purposes) <= 4000);

grant update (name, description, registration_number, total_shares, holding_type, assets_range,
              type, size_tier, deed_number, deed_date, deed_court, gaw_registered_at, gaw_certificate_expires, purposes)
  on public.waqfs to authenticated;

-- Who may change a waqf's own registers: its admin, or a platform admin
create or replace function public.is_waqf_admin(p_waqf uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_platform_admin()
      or exists (select 1 from public.profiles where id = auth.uid() and waqf_id = p_waqf and role = 'admin')
$$;
revoke all on function public.is_waqf_admin(uuid) from public, anon;
grant execute on function public.is_waqf_admin(uuid) to authenticated;

-- 2) Nazirs (R14 eligibility and residency, R15 court appointment, powers and fees)
create table if not exists public.waqf_nazirs (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 2 and 160),
  kind text not null default 'individual' check (kind in ('individual', 'entity')),
  national_id text check (national_id is null or national_id ~ '^[0-9]{10}$'),
  nationality text check (nationality is null or char_length(nationality) <= 60),
  saudi_resident boolean not null default true,
  appointment_court text check (appointment_court is null or char_length(appointment_court) <= 120),
  appointment_ref text check (appointment_ref is null or char_length(appointment_ref) <= 60),
  appointed_at date,
  term_ends date,
  powers text check (powers is null or char_length(powers) <= 2000),
  fee_basis text check (fee_basis is null or char_length(fee_basis) <= 500),
  status text not null default 'active' check (status in ('active', 'ended')),
  ended_at date,
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (term_ends is null or appointed_at is null or term_ends >= appointed_at)
);
create index if not exists waqf_nazirs_waqf on public.waqf_nazirs(waqf_id, status);

-- 3) Bank accounts in the waqf's name (R04, R05; R27 for a fundraising account)
create table if not exists public.waqf_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  bank_name text not null check (char_length(bank_name) between 2 and 80),
  account_name text not null check (char_length(account_name) between 2 and 160),
  iban text not null check (iban ~ '^SA[0-9]{22}$'),
  purpose text not null default 'main' check (purpose in ('main', 'fundraising', 'other')),
  opened_at date,
  status text not null default 'active' check (status in ('active', 'closed')),
  closed_at date,
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (waqf_id, iban)
);
create index if not exists waqf_bank_accounts_waqf on public.waqf_bank_accounts(waqf_id, status);

alter table public.waqf_nazirs enable row level security;
alter table public.waqf_bank_accounts enable row level security;

drop policy if exists "nazirs read" on public.waqf_nazirs;
drop policy if exists "nazirs write" on public.waqf_nazirs;
create policy "nazirs read" on public.waqf_nazirs for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "nazirs write" on public.waqf_nazirs for all
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));

drop policy if exists "bank accounts read" on public.waqf_bank_accounts;
drop policy if exists "bank accounts write" on public.waqf_bank_accounts;
create policy "bank accounts read" on public.waqf_bank_accounts for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
create policy "bank accounts write" on public.waqf_bank_accounts for all
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));

revoke all on public.waqf_nazirs, public.waqf_bank_accounts from anon, authenticated;
grant select, insert, update on public.waqf_nazirs, public.waqf_bank_accounts to authenticated;
-- Records are ended or closed, never deleted (records are kept 10 years, R22)

-- 4) Audit: log the changed row's waqf, and cover every waqf register
create or replace function public.log_changes()
returns trigger as $$
declare
  rec jsonb := to_jsonb(coalesce(NEW, OLD));
begin
  insert into public.audit_logs (user_id, waqf_id, action, entity_type, entity_id, changes)
  values (
    auth.uid(),
    coalesce(
      case when TG_TABLE_NAME = 'waqfs' then (rec->>'id')::uuid else (rec->>'waqf_id')::uuid end,
      (select waqf_id from public.profiles where id = auth.uid())
    ),
    TG_OP,
    TG_TABLE_NAME,
    (rec->>'id')::uuid,
    case
      when TG_OP = 'INSERT' then jsonb_build_object('new', to_jsonb(NEW))
      when TG_OP = 'UPDATE' then jsonb_build_object('old', to_jsonb(OLD), 'new', to_jsonb(NEW))
      else jsonb_build_object('old', to_jsonb(OLD))
    end
  );
  return null;
end;
$$ language plpgsql security definer set search_path = public;

do $$
declare t text;
begin
  foreach t in array array['waqfs', 'waqf_nazirs', 'waqf_bank_accounts', 'budgets', 'investments', 'contracts', 'decisions', 'meetings', 'waqifs']
  loop
    execute format('drop trigger if exists audit_%1$s on public.%1$I', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I for each row execute procedure public.log_changes()', t);
  end loop;
end $$;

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

-- ============================================================
-- 20: compliance evidence register
-- Evidence for the rules the system cannot check from its own data: a bank
-- letter, the audit report, a GAW filing reference, an adopted policy, a court
-- permission, or a signed declaration. Each item is tied to one rule from the
-- Masheed Waqf Rulebook (R01–R31 binding, G01–G23 guidance) and has a date and
-- an optional expiry, so the compliance score can tell current evidence from old.
-- Evidence is withdrawn, never deleted (records are kept 10 years, R22).
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.compliance_evidence (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  rule_code text not null check (rule_code ~ '^[RG][0-9]{2}$'),
  kind text not null default 'document' check (kind in ('document', 'court_ref', 'filing_ref', 'declaration')),
  title text not null check (char_length(title) between 3 and 200),
  reference text check (reference is null or char_length(reference) <= 80),
  evidence_date date not null,
  valid_until date,
  document_id uuid references public.documents(id) on delete set null,
  notes text check (notes is null or char_length(notes) <= 2000),
  status text not null default 'active' check (status in ('active', 'withdrawn')),
  withdrawn_reason text check (withdrawn_reason is null or char_length(withdrawn_reason) <= 500),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (valid_until is null or valid_until >= evidence_date)
);
create index if not exists compliance_evidence_waqf on public.compliance_evidence(waqf_id, rule_code, status);

alter table public.compliance_evidence enable row level security;
drop policy if exists "evidence read" on public.compliance_evidence;
drop policy if exists "evidence insert" on public.compliance_evidence;
drop policy if exists "evidence update" on public.compliance_evidence;
create policy "evidence read" on public.compliance_evidence for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
-- The waqf's admin or supervisor records evidence; only the admin withdraws it
create policy "evidence insert" on public.compliance_evidence for insert
  with check (public.is_platform_admin()
              or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor') and status = 'active'));
create policy "evidence update" on public.compliance_evidence for update
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));

revoke all on public.compliance_evidence from anon, authenticated;
grant select, insert on public.compliance_evidence to authenticated;
grant update (status, withdrawn_reason) on public.compliance_evidence to authenticated;

-- A document attached as evidence must belong to the same waqf
create or replace function public.check_evidence_document()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.document_id is not null and not exists (
    select 1 from public.documents where id = new.document_id and waqf_id = new.waqf_id
  ) then
    raise exception 'document_other_waqf';
  end if;
  return new;
end;
$$;
drop trigger if exists compliance_evidence_document on public.compliance_evidence;
create trigger compliance_evidence_document before insert or update of document_id on public.compliance_evidence
  for each row execute procedure public.check_evidence_document();

drop trigger if exists audit_compliance_evidence on public.compliance_evidence;
create trigger audit_compliance_evidence after insert or update or delete on public.compliance_evidence
  for each row execute procedure public.log_changes();

-- ============================================================
-- 21: money fixes
-- 1) A distribution posted the full requested amount to the ledger but paid only the
--    shares held by active beneficiaries; the rest vanished from the books. Now the
--    ledger shows what was paid, the remainder stays in available yield, and both
--    are recorded on the distribution. The ledger entry uses the waqf's main account.
-- 2) Beneficiary shares can no longer add up to more than the waqf's total shares.
-- 3) Expenses can be charged to a budget line, so budgets show real spending.
-- 4) Platform totals per waqf are summed in the database (no 1,000-row cut-off).
-- Run on the Masheed project only.
-- ============================================================

-- 1) Distributions record what was paid
alter table public.distributions add column if not exists paid_amount numeric(20,2);
alter table public.distributions add column if not exists unallocated_amount numeric(20,2);

drop function if exists public.distribute_yield(numeric, uuid);
create function public.distribute_yield(p_amount numeric, p_waqf_id uuid)
returns uuid as $$
declare
  v_total_shares numeric;
  v_available numeric;
  v_dist_id uuid;
  v_paid numeric := 0;
  v_account uuid;
  b record;
  v_payout numeric;
begin
  -- Permission and waqf checks happen in execute_approval, the only caller.
  if p_waqf_id is null then raise exception 'لم يُحدَّد الوقف'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'المبلغ يجب أن يكون أكبر من صفر'; end if;

  -- Available yield = yield income (ri'a) - what has been paid out
  select coalesce(sum(amount) filter (where type = 'income' and is_yield), 0)
       - coalesce(sum(amount) filter (where type = 'distribution'), 0)
    into v_available
    from public.transactions where waqf_id = p_waqf_id;
  if p_amount > v_available then
    raise exception 'المبلغ يتجاوز الريع المتاح للتوزيع (% ر.س)', v_available;
  end if;

  select total_shares into v_total_shares from public.waqfs where id = p_waqf_id;
  if coalesce(v_total_shares, 0) <= 0 then raise exception 'الوقف بدون أسهم (total_shares = 0)'; end if;

  insert into public.distributions (waqf_id, total_amount, status)
  values (p_waqf_id, p_amount, 'pending')
  returning id into v_dist_id;

  for b in
    select id, shares_owned from public.beneficiaries
    where waqf_id = p_waqf_id and status = 'active' and shares_owned > 0
  loop
    v_payout := round((b.shares_owned / v_total_shares) * p_amount, 2);
    insert into public.distribution_payouts (distribution_id, beneficiary_id, amount, shares_at_time)
    values (v_dist_id, b.id, v_payout, b.shares_owned);
    update public.beneficiaries set wallet_balance = wallet_balance + v_payout where id = b.id;
    v_paid := v_paid + v_payout;
  end loop;

  if v_paid <= 0 then raise exception 'لا يوجد مستفيدون نشطون لهم أسهم'; end if;

  select id into v_account from public.waqf_bank_accounts
  where waqf_id = p_waqf_id and status = 'active' order by (purpose = 'main') desc, created_at limit 1;

  -- Ledger shows what was actually paid; the rest stays in available yield
  insert into public.transactions (waqf_id, amount, type, category, is_yield, description, reference_no, bank_account_id)
  values (p_waqf_id, v_paid, 'distribution', 'distribution', false,
          'توزيع ريع على المستفيدين حسب الأسهم', 'DIST-' || v_dist_id::text, v_account);

  update public.distributions
     set status = 'completed', paid_amount = v_paid, unallocated_amount = p_amount - v_paid
   where id = v_dist_id;
  return v_dist_id;
end;
$$ language plpgsql security definer set search_path = public;
revoke all on function public.distribute_yield(numeric, uuid) from public, anon, authenticated;

-- 2) Shares of living beneficiaries cannot exceed the waqf's total
create or replace function public.check_beneficiary_shares()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_total numeric;
  v_sum numeric;
begin
  select total_shares into v_total from public.waqfs where id = new.waqf_id;
  if coalesce(v_total, 0) <= 0 then return new; end if;
  select coalesce(sum(shares_owned), 0) into v_sum from public.beneficiaries
  where waqf_id = new.waqf_id and id <> new.id and status <> 'deceased';
  if new.status <> 'deceased' and v_sum + coalesce(new.shares_owned, 0) > v_total then
    raise exception 'shares_exceed_total: % of %', v_sum + coalesce(new.shares_owned, 0), v_total;
  end if;
  return new;
end;
$$;
drop trigger if exists beneficiaries_share_cap on public.beneficiaries;
create trigger beneficiaries_share_cap before insert or update of shares_owned, status, waqf_id on public.beneficiaries
  for each row execute procedure public.check_beneficiary_shares();

create or replace function public.check_waqf_total_shares()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_sum numeric;
begin
  if coalesce(new.total_shares, 0) <= 0 then return new; end if;
  select coalesce(sum(shares_owned), 0) into v_sum from public.beneficiaries where waqf_id = new.id and status <> 'deceased';
  if v_sum > new.total_shares then
    raise exception 'total_below_assigned: % assigned', v_sum;
  end if;
  return new;
end;
$$;
drop trigger if exists waqfs_total_shares on public.waqfs;
create trigger waqfs_total_shares before update of total_shares on public.waqfs
  for each row execute procedure public.check_waqf_total_shares();

-- 3) Expenses charged to a budget line (same waqf)
alter table public.transactions add column if not exists budget_id uuid references public.budgets(id) on delete set null;
create index if not exists transactions_budget on public.transactions(budget_id);

create or replace function public.check_transaction_links()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.budget_id is not null and not exists (select 1 from public.budgets where id = new.budget_id and waqf_id = new.waqf_id) then
    raise exception 'budget_other_waqf';
  end if;
  if new.bank_account_id is not null and not exists (select 1 from public.waqf_bank_accounts where id = new.bank_account_id and waqf_id = new.waqf_id) then
    raise exception 'account_other_waqf';
  end if;
  return new;
end;
$$;
drop trigger if exists transactions_links on public.transactions;
create trigger transactions_links before insert or update of budget_id, bank_account_id, waqf_id on public.transactions
  for each row execute procedure public.check_transaction_links();

-- 4) Per-waqf totals for the platform admin's "all waqfs" page
create or replace function public.platform_waqf_totals()
returns table (waqf_id uuid, assets_value numeric, income numeric, distributed numeric, active_beneficiaries bigint)
language sql stable security definer set search_path = public as $$
  select w.id,
    (select coalesce(sum(valuation), 0) from public.assets a where a.waqf_id = w.id),
    (select coalesce(sum(amount), 0) from public.transactions t where t.waqf_id = w.id and t.type = 'income'),
    (select coalesce(sum(amount), 0) from public.transactions t where t.waqf_id = w.id and t.type = 'distribution'),
    (select count(*) from public.beneficiaries b where b.waqf_id = w.id and b.status = 'active')
  from public.waqfs w
  where public.is_platform_admin()
$$;
revoke all on function public.platform_waqf_totals() from public, anon;
grant execute on function public.platform_waqf_totals() to authenticated;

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

-- ============================================================
-- 23: GAW deadlines
-- Things the waqf owes the General Authority for Awqaf by a date:
--   * registration_update (R02): a change to registered data must reach GAW within
--     15 working days. Opened automatically when the waqf's registered fields, its
--     nazirs, its assets or its deed change. One open update per waqf collects every
--     change; its deadline runs from the first one.
--   * encumbrance_notice (R26): GAW is told within 10 working days of a mortgage or
--     substitution. Opened automatically when an asset is mortgaged or substituted.
--   * gaw_request (R29): a request or inspection notice from GAW, entered by the
--     waqf with the deadline GAW gave.
-- Working days are Sunday to Thursday; public holidays are not deducted.
-- A deadline is filed (with GAW's reference) or cancelled (with a reason), never deleted.
-- Run on the Masheed project only.
-- ============================================================

create or replace function public.riyadh_today()
returns date language sql stable as $$ select (now() at time zone 'Asia/Riyadh')::date $$;

-- The date n working days (Sunday–Thursday) after d
create or replace function public.add_working_days(d date, n int)
returns date language plpgsql immutable as $$
declare
  r date := d;
  k int := 0;
begin
  while k < n loop
    r := r + 1;
    if extract(dow from r) between 0 and 4 then k := k + 1; end if;
  end loop;
  return r;
end;
$$;

create table if not exists public.gaw_deadlines (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  kind text not null check (kind in ('registration_update', 'encumbrance_notice', 'gaw_request')),
  rule_code text not null check (rule_code in ('R02', 'R26', 'R29')),
  title text not null check (char_length(title) between 3 and 200),
  changes text[] not null default '{}',
  source_table text,
  source_id uuid,
  request_ref text check (request_ref is null or char_length(request_ref) <= 80),
  opened_on date not null default public.riyadh_today(),
  due_date date not null,
  status text not null default 'open' check (status in ('open', 'filed', 'cancelled')),
  filed_on date,
  filing_ref text check (filing_ref is null or char_length(filing_ref) between 2 and 80),
  notes text check (notes is null or char_length(notes) <= 2000),
  cancelled_reason text check (cancelled_reason is null or char_length(cancelled_reason) between 3 and 500),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (due_date >= opened_on),
  check (status <> 'filed' or (filed_on is not null and filing_ref is not null and filed_on >= opened_on)),
  check (status <> 'cancelled' or cancelled_reason is not null),
  check ((kind = 'registration_update' and rule_code = 'R02') or (kind = 'encumbrance_notice' and rule_code = 'R26') or (kind = 'gaw_request' and rule_code = 'R29'))
);
create index if not exists gaw_deadlines_waqf on public.gaw_deadlines(waqf_id, status, due_date);
create unique index if not exists gaw_deadlines_one_open_update on public.gaw_deadlines(waqf_id)
  where kind = 'registration_update' and status = 'open';

alter table public.gaw_deadlines enable row level security;
drop policy if exists "deadlines read" on public.gaw_deadlines;
drop policy if exists "deadlines insert" on public.gaw_deadlines;
drop policy if exists "deadlines update" on public.gaw_deadlines;
create policy "deadlines read" on public.gaw_deadlines for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
-- People enter GAW requests only; the other kinds come from the triggers below
create policy "deadlines insert" on public.gaw_deadlines for insert
  with check (kind = 'gaw_request' and status = 'open'
              and (public.is_platform_admin()
                   or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor'))));
-- Only the waqf's admin files or cancels
create policy "deadlines update" on public.gaw_deadlines for update
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));

revoke all on public.gaw_deadlines from anon, authenticated;
grant select on public.gaw_deadlines to authenticated;
grant insert (waqf_id, kind, rule_code, title, request_ref, opened_on, due_date, notes) on public.gaw_deadlines to authenticated;
grant update (status, filed_on, filing_ref, notes, cancelled_reason) on public.gaw_deadlines to authenticated;

-- An open deadline is filed or cancelled once; a closed one stays closed
create or replace function public.check_deadline_change()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.status <> 'open' and (new.status, new.filed_on, new.filing_ref, new.cancelled_reason) is distinct from (old.status, old.filed_on, old.filing_ref, old.cancelled_reason) then
      raise exception 'deadline_closed';
    end if;
  end if;
  if new.status = 'filed' and new.filed_on > public.riyadh_today() then
    raise exception 'filed_in_future';
  end if;
  if new.status = 'open' and (new.filed_on is not null or new.filing_ref is not null or new.cancelled_reason is not null) then
    raise exception 'open_with_closing_fields';
  end if;
  return new;
end;
$$;
drop trigger if exists gaw_deadlines_check on public.gaw_deadlines;
create trigger gaw_deadlines_check before insert or update on public.gaw_deadlines
  for each row execute procedure public.check_deadline_change();

drop trigger if exists audit_gaw_deadlines on public.gaw_deadlines;
create trigger audit_gaw_deadlines after insert or update or delete on public.gaw_deadlines
  for each row execute procedure public.log_changes();

-- Open (or add to) the waqf's registration update. Nothing is owed before the waqf is registered.
create or replace function public.note_registration_change(p_waqf uuid, p_change text, p_table text, p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_open uuid;
begin
  if not exists (select 1 from waqfs where id = p_waqf and gaw_registered_at is not null) then
    return;
  end if;
  select id into v_open from gaw_deadlines
   where waqf_id = p_waqf and kind = 'registration_update' and status = 'open'
   for update;
  if v_open is null then
    insert into gaw_deadlines (waqf_id, kind, rule_code, title, changes, source_table, source_id, opened_on, due_date, created_by)
    values (p_waqf, 'registration_update', 'R02', 'تحديث بيانات الوقف لدى الهيئة', array[p_change], p_table, p_id,
            riyadh_today(), add_working_days(riyadh_today(), 15), auth.uid());
  else
    update gaw_deadlines set changes = array_append(changes, p_change) where id = v_open;
  end if;
end;
$$;
revoke all on function public.note_registration_change(uuid, text, text, uuid) from public, anon, authenticated;

create or replace function public.track_registration_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  c text;
begin
  if tg_table_name = 'waqfs' then
    -- Registration itself (gaw_registered_at going from empty to set) is not an update
    if old.gaw_registered_at is null then return new; end if;
    if new.name is distinct from old.name then perform note_registration_change(new.id, 'تغيير اسم الوقف', 'waqfs', new.id); end if;
    if (new.deed_number, new.deed_date, new.deed_court) is distinct from (old.deed_number, old.deed_date, old.deed_court) then
      perform note_registration_change(new.id, 'تغيير بيانات الصك', 'waqfs', new.id);
    end if;
    if new.purposes is distinct from old.purposes then perform note_registration_change(new.id, 'تغيير أغراض الوقف', 'waqfs', new.id); end if;
    if new.type is distinct from old.type then perform note_registration_change(new.id, 'تغيير نوع الوقف', 'waqfs', new.id); end if;
  elsif tg_table_name = 'waqf_nazirs' then
    if tg_op = 'INSERT' then c := 'تعيين ناظر: ' || new.full_name;
    elsif new.status is distinct from old.status then c := 'انتهاء نظارة: ' || new.full_name;
    elsif (new.national_id, new.appointment_ref) is distinct from (old.national_id, old.appointment_ref) then c := 'تعديل بيانات الناظر: ' || new.full_name;
    end if;
    if c is not null then perform note_registration_change(new.waqf_id, c, 'waqf_nazirs', new.id); end if;
  elsif tg_table_name = 'assets' then
    if tg_op = 'INSERT' then c := 'أصل جديد: ' || new.name;
    elsif new.status is distinct from old.status and new.status = 'sold' then c := 'بيع أصل: ' || new.name;
    elsif new.deed_number is distinct from old.deed_number then c := 'تغيير صك أصل: ' || new.name;
    end if;
    if c is not null and new.waqf_id is not null then perform note_registration_change(new.waqf_id, c, 'assets', new.id); end if;
  elsif tg_table_name = 'waqf_deed_amendments' then
    perform note_registration_change(new.waqf_id, case new.kind when 'interpretation' then 'تفسير لشرط في الصك' else 'تعديل على شروط الصك' end, 'waqf_deed_amendments', new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists gaw_track_waqfs on public.waqfs;
create trigger gaw_track_waqfs after update on public.waqfs
  for each row execute procedure public.track_registration_changes();
drop trigger if exists gaw_track_nazirs on public.waqf_nazirs;
create trigger gaw_track_nazirs after insert or update on public.waqf_nazirs
  for each row execute procedure public.track_registration_changes();
drop trigger if exists gaw_track_assets on public.assets;
create trigger gaw_track_assets after insert or update on public.assets
  for each row execute procedure public.track_registration_changes();
drop trigger if exists gaw_track_amendments on public.waqf_deed_amendments;
create trigger gaw_track_amendments after insert on public.waqf_deed_amendments
  for each row execute procedure public.track_registration_changes();

-- A mortgage or substitution opens a 10-working-day notice (R26)
create or replace function public.track_encumbrance()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.waqf_id is null or coalesce(new.encumbrance, 'none') = 'none' then return new; end if;
  if tg_op = 'UPDATE' and new.encumbrance is not distinct from old.encumbrance then return new; end if;
  insert into gaw_deadlines (waqf_id, kind, rule_code, title, source_table, source_id, opened_on, due_date, created_by)
  values (new.waqf_id, 'encumbrance_notice', 'R26',
          case new.encumbrance when 'mortgaged' then 'إبلاغ الهيئة برهن: ' else 'إبلاغ الهيئة باستبدال: ' end || new.name,
          'assets', new.id, riyadh_today(), add_working_days(riyadh_today(), 10), auth.uid());
  return new;
end;
$$;
drop trigger if exists gaw_track_encumbrance on public.assets;
create trigger gaw_track_encumbrance after insert or update of encumbrance on public.assets
  for each row execute procedure public.track_encumbrance();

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

-- ============================================================
-- 25: records that can't be lost (R22: records are kept 10 years and can be retrieved)
-- 1) Documents are archived with a reason, never deleted. New files go to a private
--    storage bucket (one folder per waqf) instead of being stored inside the row.
-- 2) The ledger, distributions, payouts, approvals and the audit log cannot be deleted.
--    An asset or beneficiary can be deleted only while nothing refers to it (a data-entry
--    mistake); once it has history it is kept and its status changed instead.
-- 3) Settling beneficiaries' balances records the bank transfer reference and date on
--    every payout it settles. Two ways round the maker-checker approval are closed:
--    the old settle_wallets() function, and updating payouts directly.
-- Run on the Masheed project only.
-- ============================================================

-- 1) DOCUMENTS
alter table public.documents
  add column if not exists status text not null default 'active',
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid references auth.users on delete set null,
  add column if not exists archive_reason text,
  add column if not exists storage_path text,
  add column if not exists file_size bigint,
  add column if not exists mime_type text;
alter table public.documents drop constraint if exists documents_status_check;
alter table public.documents add constraint documents_status_check check (status in ('active', 'archived'));
alter table public.documents drop constraint if exists documents_archive_reason_check;
alter table public.documents add constraint documents_archive_reason_check
  check ((status = 'active' and archive_reason is null) or (status = 'archived' and char_length(coalesce(archive_reason, '')) between 3 and 500));
alter table public.documents drop constraint if exists documents_storage_path_check;
alter table public.documents add constraint documents_storage_path_check
  check (storage_path is null or (char_length(storage_path) <= 400 and starts_with(storage_path, waqf_id::text || '/') and position('..' in storage_path) = 0));

drop policy if exists "docs delete" on public.documents;
drop policy if exists "docs update" on public.documents;
create policy "docs update" on public.documents for update
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));
revoke delete, update on public.documents from anon, authenticated;
grant update (status, archive_reason) on public.documents to authenticated;

create or replace function public.check_document()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'active'; new.archive_reason := null; new.archived_at := null; new.archived_by := null;
    -- The file must already be in the waqf's own folder of the bucket
    if new.storage_path is not null and not exists (
      select 1 from storage.objects where bucket_id = 'waqf-docs' and name = new.storage_path
    ) then
      raise exception 'file_missing';
    end if;
  elsif new.status is distinct from old.status then
    if new.status = 'archived' then
      new.archived_at := now(); new.archived_by := auth.uid();
    else
      new.archived_at := null; new.archived_by := null; new.archive_reason := null;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists documents_check on public.documents;
create trigger documents_check before insert or update on public.documents
  for each row execute procedure public.check_document();

-- Private bucket, one folder per waqf: <waqf_id>/<random>/<file name>. Files are never replaced or removed.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('waqf-docs', 'waqf-docs', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "waqf docs read" on storage.objects;
drop policy if exists "waqf docs insert" on storage.objects;
create policy "waqf docs read" on storage.objects for select to authenticated
  using (bucket_id = 'waqf-docs' and (public.is_platform_admin() or (storage.foldername(name))[1] = public.get_user_waqf_id()::text));
create policy "waqf docs insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'waqf-docs' and (
    public.is_platform_admin()
    or ((storage.foldername(name))[1] = public.get_user_waqf_id()::text and public.my_role() in ('admin', 'supervisor'))));

-- 2) NO DELETES ON THE FINANCIAL RECORD
drop policy if exists "tx delete" on public.transactions;
revoke delete on public.transactions, public.distributions, public.distribution_payouts,
  public.approval_requests, public.audit_logs from anon, authenticated;

create or replace function public.guard_record_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'assets' then
    if exists (select 1 from transactions where asset_id = old.id)
       or exists (select 1 from documents where asset_id = old.id)
       or exists (select 1 from contracts where asset_id = old.id)
       or exists (select 1 from maintenance_tasks where asset_id = old.id)
       or exists (select 1 from listing_requests where asset_id = old.id) then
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
drop trigger if exists assets_guard_delete on public.assets;
create trigger assets_guard_delete before delete on public.assets
  for each row execute procedure public.guard_record_delete();
drop trigger if exists beneficiaries_guard_delete on public.beneficiaries;
create trigger beneficiaries_guard_delete before delete on public.beneficiaries
  for each row execute procedure public.guard_record_delete();

-- 3) SETTLEMENT WITH A TRANSFER REFERENCE
alter table public.distribution_payouts
  add column if not exists transfer_ref text check (transfer_ref is null or char_length(transfer_ref) between 2 and 80),
  add column if not exists transferred_on date,
  add column if not exists settlement_id uuid references public.approval_requests(id);

-- Payouts change only through an approved settlement
drop policy if exists "payouts update" on public.distribution_payouts;
revoke update, insert on public.distribution_payouts from anon, authenticated;
revoke execute on function public.settle_wallets() from public, anon, authenticated;

drop function if exists public.execute_approval(uuid);
create or replace function public.execute_approval(p_id uuid, p_transfer_ref text default null, p_transfer_date date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_req public.approval_requests%rowtype;
  v_result jsonb;
  v_dist uuid;
  v_count integer;
  v_total numeric;
  v_ref text := nullif(trim(p_transfer_ref), '');
begin
  select * into v_req from public.approval_requests where id = p_id for update;
  if not found then raise exception 'الطلب غير موجود'; end if;

  if not (public.is_platform_admin() or v_req.waqf_id = public.get_user_waqf_id()) then
    raise exception 'غير مصرح: الطلب ليس ضمن وقفك';
  end if;
  if public.my_role() not in ('admin','supervisor') and not public.is_platform_admin() then
    raise exception 'غير مصرح: التنفيذ متاح للمدير والمشرف فقط';
  end if;
  if v_req.status = 'executed' then raise exception 'هذا الطلب نُفّذ بالفعل'; end if;
  if v_req.status <> 'approved' then
    raise exception 'لا يمكن التنفيذ قبل الاعتماد (الحالة الحالية: %)', v_req.status;
  end if;

  if v_req.type = 'distribute_yield' then
    v_dist := public.distribute_yield(v_req.amount, v_req.waqf_id);
    v_result := jsonb_build_object('distribution_id', v_dist);
  elsif v_req.type = 'settle_wallets' then
    -- The bank transfer has been made; its reference and date go on every payout it settles
    if v_ref is null or char_length(v_ref) not between 2 and 80 then raise exception 'transfer_ref_required'; end if;
    if p_transfer_date is null or p_transfer_date > public.riyadh_today() then raise exception 'transfer_date_invalid'; end if;
    if p_transfer_date < (v_req.decided_at at time zone 'Asia/Riyadh')::date - 30 then raise exception 'transfer_date_invalid'; end if;

    select count(*), coalesce(sum(p.amount), 0) into v_count, v_total
      from public.distribution_payouts p join public.distributions d on d.id = p.distribution_id
     where p.status = 'unpaid' and d.waqf_id = v_req.waqf_id;
    if v_count = 0 then raise exception 'nothing_to_settle'; end if;

    update public.distribution_payouts p
       set status = 'transferred', transfer_ref = v_ref, transferred_on = p_transfer_date, settlement_id = v_req.id
      from public.distributions d
     where p.distribution_id = d.id and p.status = 'unpaid' and d.waqf_id = v_req.waqf_id;

    update public.beneficiaries set wallet_balance = 0 where wallet_balance > 0 and waqf_id = v_req.waqf_id;

    v_result := jsonb_build_object('settled_payouts', v_count, 'total', v_total, 'transfer_ref', v_ref, 'transferred_on', p_transfer_date);
  else
    raise exception 'نوع طلب غير معروف: %', v_req.type;
  end if;

  update public.approval_requests
     set status = 'executed', executed_by = auth.uid(), executed_at = now(), result = v_result
   where id = p_id;
  return v_result;
end;
$$;
revoke all on function public.execute_approval(uuid, text, date) from public, anon;
grant execute on function public.execute_approval(uuid, text, date) to authenticated;

-- ============================================================
-- 26: governance depth
-- Board and committee members (independence, roles), attendance at each meeting,
-- votes and recusals on each decision, yearly conflict-of-interest declarations, and
-- follow-up on decisions (owner, due date, implementation, review).
-- Feeds the governance maturity checks G10, G11, G14, G15 and G17.
--
-- It also moves the decision rules into the database: the approver can't be the person
-- who recorded the decision, a decided decision can't be rewritten or re-decided, a
-- decision with votes follows the majority, and meetings and decisions are never deleted.
-- Run on the Masheed project only.
-- ============================================================

-- The number of board meetings a year the waqf has adopted (G10)
alter table public.waqfs add column if not exists board_meetings_per_year int not null default 4
  check (board_meetings_per_year between 1 and 24);
grant update (board_meetings_per_year) on public.waqfs to authenticated;

-- 1) Members of the board and committees
create table if not exists public.board_members (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 2 and 160),
  body text not null default 'مجلس النظارة' check (char_length(body) between 2 and 120),
  is_board boolean not null default true,
  role text not null default 'member' check (role in ('chair', 'member', 'secretary')),
  independent boolean not null default false,
  appointed_on date,
  ended_on date,
  status text not null default 'active' check (status in ('active', 'ended')),
  created_at timestamptz not null default now(),
  check (ended_on is null or appointed_on is null or ended_on >= appointed_on),
  check (status = 'active' or ended_on is not null)
);
create index if not exists board_members_waqf on public.board_members(waqf_id, status);

-- 2) Attendance
create table if not exists public.meeting_attendance (
  meeting_id uuid not null references public.meetings(id) on delete cascade,
  member_id uuid not null references public.board_members(id),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  status text not null check (status in ('present', 'absent', 'excused')),
  recorded_at timestamptz not null default now(),
  primary key (meeting_id, member_id)
);

-- 3) Votes and recusals
create table if not exists public.decision_votes (
  decision_id uuid not null references public.decisions(id) on delete cascade,
  member_id uuid not null references public.board_members(id),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  vote text not null check (vote in ('for', 'against', 'abstain', 'recused')),
  conflict boolean not null default false,
  conflict_note text check (conflict_note is null or char_length(conflict_note) <= 1000),
  recorded_at timestamptz not null default now(),
  primary key (decision_id, member_id),
  -- A member with a conflict of interest steps out of the vote
  check (not conflict or vote = 'recused')
);

-- 4) Yearly conflict-of-interest declarations (G17)
create table if not exists public.conflict_declarations (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  member_id uuid not null references public.board_members(id),
  year int not null check (year between 2000 and 2100),
  has_conflict boolean not null,
  details text check (details is null or char_length(details) <= 2000),
  declared_on date not null default public.riyadh_today(),
  created_at timestamptz not null default now(),
  unique (member_id, year),
  check (not has_conflict or char_length(coalesce(details, '')) >= 3)
);

-- 5) Decision follow-up (G14)
alter table public.decisions
  add column if not exists owner text check (owner is null or char_length(owner) <= 160),
  add column if not exists due_date date,
  add column if not exists implemented_on date,
  add column if not exists implementation_note text check (implementation_note is null or char_length(implementation_note) <= 2000),
  add column if not exists reviewed_on date,
  add column if not exists review_note text check (review_note is null or char_length(review_note) <= 2000);

-- RLS: everyone in the waqf reads; the admin manages members; admin or supervisor records the rest
alter table public.board_members enable row level security;
alter table public.meeting_attendance enable row level security;
alter table public.decision_votes enable row level security;
alter table public.conflict_declarations enable row level security;
do $$
declare t text;
begin
  foreach t in array array['board_members', 'meeting_attendance', 'decision_votes', 'conflict_declarations']
  loop
    execute format('drop policy if exists "%1$s read" on public.%1$I', t);
    execute format('drop policy if exists "%1$s insert" on public.%1$I', t);
    execute format('drop policy if exists "%1$s update" on public.%1$I', t);
    execute format('create policy "%1$s read" on public.%1$I for select using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id())', t);
    if t = 'board_members' then
      execute format('create policy "%1$s insert" on public.%1$I for insert with check (public.is_waqf_admin(waqf_id))', t);
      execute format('create policy "%1$s update" on public.%1$I for update using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id))', t);
    else
      execute format('create policy "%1$s insert" on public.%1$I for insert with check (public.is_waqf_staff(waqf_id))', t);
      execute format('create policy "%1$s update" on public.%1$I for update using (public.is_waqf_staff(waqf_id)) with check (public.is_waqf_staff(waqf_id))', t);
    end if;
    execute format('revoke all on public.%1$I from anon, authenticated', t);
    execute format('grant select, insert on public.%1$I to authenticated', t);
    execute format('drop trigger if exists audit_%1$s on public.%1$I', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I for each row execute procedure public.log_changes()', t);
  end loop;
end $$;
grant update (body, is_board, role, independent, appointed_on, ended_on, status) on public.board_members to authenticated;
-- Upserts rewrite the key columns too; the trigger re-checks the meeting, member and waqf on every write
grant update (meeting_id, member_id, waqf_id, status) on public.meeting_attendance to authenticated;
grant update (decision_id, member_id, waqf_id, vote, conflict, conflict_note) on public.decision_votes to authenticated;
grant update (has_conflict, details) on public.conflict_declarations to authenticated;

-- Meetings and decisions are kept (R22)
drop policy if exists "meetings delete" on public.meetings;
drop policy if exists "decisions delete" on public.decisions;
revoke delete on public.meetings, public.decisions from anon, authenticated;
revoke update on public.decisions from anon, authenticated;
grant update (title, type, description, reason, impact_analysis, meeting_id, status, owner, due_date,
              implemented_on, implementation_note, reviewed_on, review_note) on public.decisions to authenticated;

-- Links stay inside one waqf; attendance and votes are frozen once the meeting is documented
create or replace function public.check_governance_links()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_waqf uuid;
  v_meeting uuid;
  v_status text;
begin
  if tg_table_name = 'meeting_attendance' then
    select waqf_id, status into v_waqf, v_status from meetings where id = new.meeting_id;
    if v_status = 'documented' then raise exception 'meeting_documented'; end if;
    new.waqf_id := v_waqf;
  elsif tg_table_name = 'decision_votes' then
    select waqf_id, status, meeting_id into v_waqf, v_status, v_meeting from decisions where id = new.decision_id;
    if v_status <> 'pending' then raise exception 'decision_closed'; end if;
    new.waqf_id := v_waqf;
    -- Only a member recorded present at the decision's meeting can vote there
    if v_meeting is not null and exists (select 1 from meeting_attendance where meeting_id = v_meeting)
       and not exists (select 1 from meeting_attendance where meeting_id = v_meeting and member_id = new.member_id and status = 'present') then
      raise exception 'not_present';
    end if;
  elsif tg_table_name = 'conflict_declarations' then
    select waqf_id into v_waqf from board_members where id = new.member_id;
    new.waqf_id := v_waqf;
  end if;
  if not exists (select 1 from board_members where id = new.member_id and waqf_id = new.waqf_id) then
    raise exception 'member_other_waqf';
  end if;
  if tg_op = 'INSERT' and tg_table_name <> 'conflict_declarations'
     and not exists (select 1 from board_members where id = new.member_id and status = 'active') then
    raise exception 'member_inactive';
  end if;
  return new;
end;
$$;
drop trigger if exists meeting_attendance_links on public.meeting_attendance;
create trigger meeting_attendance_links before insert or update on public.meeting_attendance
  for each row execute procedure public.check_governance_links();
drop trigger if exists decision_votes_links on public.decision_votes;
create trigger decision_votes_links before insert or update on public.decision_votes
  for each row execute procedure public.check_governance_links();
drop trigger if exists conflict_declarations_links on public.conflict_declarations;
create trigger conflict_declarations_links before insert or update on public.conflict_declarations
  for each row execute procedure public.check_governance_links();

-- A meeting is documented only with its attendance; then it stays documented
create or replace function public.check_meeting_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'documented' and new.status is distinct from old.status then raise exception 'meeting_documented'; end if;
  if new.status = 'documented' and old.status <> 'documented'
     and exists (select 1 from board_members where waqf_id = new.waqf_id and status = 'active')
     and not exists (select 1 from meeting_attendance where meeting_id = new.id) then
    raise exception 'attendance_missing';
  end if;
  return new;
end;
$$;
drop trigger if exists meetings_check on public.meetings;
create trigger meetings_check before update on public.meetings
  for each row execute procedure public.check_meeting_change();

-- Decisions: maker-checker, majority, no rewriting after the decision, sensible follow-up dates
create or replace function public.check_decision_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_for int;
  v_against int;
begin
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.decided_by := null; new.decided_at := null;
    new.implemented_on := null; new.implementation_note := null; new.reviewed_on := null; new.review_note := null;
    new.created_by := coalesce(new.created_by, auth.uid());
    if new.meeting_id is not null and not exists (select 1 from meetings where id = new.meeting_id and waqf_id = new.waqf_id) then
      raise exception 'meeting_other_waqf';
    end if;
    return new;
  end if;

  if old.status <> 'pending' and (new.title, new.type, new.description, new.reason, new.impact_analysis, new.meeting_id, new.status)
     is distinct from (old.title, old.type, old.description, old.reason, old.impact_analysis, old.meeting_id, old.status) then
    raise exception 'decision_locked';
  end if;
  if new.meeting_id is distinct from old.meeting_id and new.meeting_id is not null
     and not exists (select 1 from meetings where id = new.meeting_id and waqf_id = new.waqf_id) then
    raise exception 'meeting_other_waqf';
  end if;

  if old.status = 'pending' and new.status <> 'pending' then
    if new.status not in ('approved', 'rejected') then raise exception 'status_invalid'; end if;
    if old.created_by = auth.uid() then raise exception 'same_person'; end if;
    select count(*) filter (where vote = 'for'), count(*) filter (where vote = 'against') into v_for, v_against
      from decision_votes where decision_id = new.id;
    if v_for + v_against > 0 then
      if new.status = 'approved' and v_for <= v_against then raise exception 'votes_against'; end if;
      if new.status = 'rejected' and v_for > v_against then raise exception 'votes_for'; end if;
    end if;
    new.decided_by := auth.uid();
    new.decided_at := now();
  else
    new.decided_by := old.decided_by;
    new.decided_at := old.decided_at;
  end if;

  if (new.implemented_on is not null or new.reviewed_on is not null) and new.status <> 'approved' then raise exception 'not_approved'; end if;
  if new.implemented_on > public.riyadh_today() or new.reviewed_on > public.riyadh_today() then raise exception 'date_in_future'; end if;
  if new.reviewed_on is not null and (new.implemented_on is null or new.reviewed_on < new.implemented_on) then raise exception 'review_before_implementation'; end if;
  return new;
end;
$$;
drop trigger if exists decisions_check on public.decisions;
create trigger decisions_check before insert or update on public.decisions
  for each row execute procedure public.check_decision_change();

-- ============================================================
-- 27: users and roles
-- 1) The waqf's admin changes a member's role or removes them from the waqf. Nobody
--    changes their own role or removes themselves, the waqf always keeps an admin, and
--    the account owner (who holds the subscription) can't be removed or demoted.
--    A removed user keeps their login but loses all access; their past work stays
--    attributed to them. Each change is written to the audit log.
-- 2) Pending invites can be listed and revoked.
-- 3) The auditor role gets its own rights: it reads the audit log and records findings
--    the admin or supervisor must answer; only an auditor closes a finding. Viewers no
--    longer read the audit log, which holds before-and-after copies of personal data
--    (G22: access to confidential data by role).
-- Run on the Masheed project only.
-- ============================================================

-- 1) ROLE CHANGES AND REMOVAL
create or replace function public.set_member_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
declare
  t record;
begin
  select id, waqf_id, account_id, role::text as role into t from profiles where id = p_user for update;
  if t.id is null or t.waqf_id is null or not public.is_waqf_admin(t.waqf_id) then raise exception 'not_allowed'; end if;
  if p_user = auth.uid() then raise exception 'not_self'; end if;
  if p_role not in ('admin', 'supervisor', 'auditor', 'viewer') then raise exception 'role_invalid'; end if;
  if t.role = p_role then return; end if;
  if t.role = 'admin' and exists (select 1 from accounts where id = t.account_id and owner_id = p_user) then raise exception 'owner'; end if;
  if t.role = 'admin' and not exists (select 1 from profiles where waqf_id = t.waqf_id and role = 'admin' and id <> p_user) then raise exception 'last_admin'; end if;
  update profiles set role = p_role::public.user_role where id = p_user;
  insert into audit_logs (user_id, waqf_id, action, entity_type, entity_id, changes)
  values (auth.uid(), t.waqf_id, 'UPDATE', 'profiles', p_user, jsonb_build_object('old', jsonb_build_object('role', t.role), 'new', jsonb_build_object('role', p_role)));
end;
$$;
revoke all on function public.set_member_role(uuid, text) from public, anon;
grant execute on function public.set_member_role(uuid, text) to authenticated;

create or replace function public.remove_member(p_user uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  t record;
  v_reason text := nullif(trim(p_reason), '');
begin
  select id, waqf_id, account_id, role::text as role, full_name into t from profiles where id = p_user for update;
  if t.id is null or t.waqf_id is null or not public.is_waqf_admin(t.waqf_id) then raise exception 'not_allowed'; end if;
  if p_user = auth.uid() then raise exception 'not_self'; end if;
  if v_reason is null or char_length(v_reason) not between 3 and 300 then raise exception 'reason_required'; end if;
  if exists (select 1 from accounts where id = t.account_id and owner_id = p_user) then raise exception 'owner'; end if;
  if t.role = 'admin' and not exists (select 1 from profiles where waqf_id = t.waqf_id and role = 'admin' and id <> p_user) then raise exception 'last_admin'; end if;
  update profiles set waqf_id = null, account_id = null, role = 'viewer' where id = p_user;
  insert into audit_logs (user_id, waqf_id, action, entity_type, entity_id, changes)
  values (auth.uid(), t.waqf_id, 'DELETE', 'profiles', p_user,
          jsonb_build_object('old', jsonb_build_object('full_name', t.full_name, 'role', t.role), 'reason', v_reason));
end;
$$;
revoke all on function public.remove_member(uuid, text) from public, anon;
grant execute on function public.remove_member(uuid, text) to authenticated;

-- 2) PENDING INVITES
create or replace function public.pending_invites(p_waqf uuid)
returns table (id uuid, email text, role text, created_at timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.id, i.email, i.role::text, i.created_at, i.expires_at
  from waqf_invites i
  where i.waqf_id = p_waqf and i.used_at is null and i.expires_at > now() and public.is_waqf_admin(p_waqf)
  order by i.created_at desc
$$;
revoke all on function public.pending_invites(uuid) from public, anon;
grant execute on function public.pending_invites(uuid) to authenticated;

create or replace function public.revoke_invite(p_invite uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_waqf uuid;
begin
  select waqf_id into v_waqf from waqf_invites where id = p_invite and used_at is null;
  if v_waqf is null or not public.is_waqf_admin(v_waqf) then raise exception 'not_allowed'; end if;
  update waqf_invites set expires_at = now() where id = p_invite;
end;
$$;
revoke all on function public.revoke_invite(uuid) from public, anon;
grant execute on function public.revoke_invite(uuid) to authenticated;

-- 3) THE AUDIT LOG BY ROLE
drop policy if exists "Waqf access: Audit Logs" on public.audit_logs;
create policy "Waqf access: Audit Logs" on public.audit_logs for select
  using (public.is_platform_admin()
         or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor', 'auditor')));

-- 4) AUDITOR FINDINGS
create table if not exists public.audit_findings (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  area text not null check (area in ('finance', 'distributions', 'assets', 'beneficiaries', 'contracts', 'governance', 'compliance', 'other')),
  severity text not null default 'medium' check (severity in ('low', 'medium', 'high')),
  title text not null check (char_length(title) between 3 and 200),
  detail text not null check (char_length(detail) between 3 and 4000),
  entity_type text check (entity_type is null or entity_type ~ '^[a-z_]{2,40}$'),
  entity_id uuid,
  due_date date,
  status text not null default 'open' check (status in ('open', 'responded', 'closed')),
  response text check (response is null or char_length(response) between 2 and 4000),
  responded_by uuid references auth.users on delete set null,
  responded_at timestamptz,
  closing_note text check (closing_note is null or char_length(closing_note) between 2 and 2000),
  closed_by uuid references auth.users on delete set null,
  closed_at timestamptz,
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists audit_findings_waqf on public.audit_findings(waqf_id, status, created_at desc);

alter table public.audit_findings enable row level security;
drop policy if exists "findings read" on public.audit_findings;
drop policy if exists "findings insert" on public.audit_findings;
drop policy if exists "findings update" on public.audit_findings;
-- Read by the waqf's admin, supervisor and auditor
create policy "findings read" on public.audit_findings for select
  using (public.is_platform_admin()
         or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor', 'auditor')));
-- Raised by an auditor (or the admin, where the waqf has no auditor)
create policy "findings insert" on public.audit_findings for insert
  with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('auditor', 'admin')));
create policy "findings update" on public.audit_findings for update
  using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor', 'auditor')))
  with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor', 'auditor')));
revoke all on public.audit_findings from anon, authenticated;
grant select on public.audit_findings to authenticated;
grant insert (waqf_id, area, severity, title, detail, entity_type, entity_id, due_date) on public.audit_findings to authenticated;
grant update (status, response, closing_note) on public.audit_findings to authenticated;

-- Management answers; the auditor closes. Whoever raised a finding can't answer it, and
-- whoever answered can't close it, so the same person never marks their own work as done.
create or replace function public.check_finding_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_role text := public.my_role()::text;
begin
  if tg_op = 'INSERT' then
    new.status := 'open'; new.response := null; new.responded_by := null; new.responded_at := null;
    new.closing_note := null; new.closed_by := null; new.closed_at := null;
    new.created_by := auth.uid();
    return new;
  end if;
  if old.status = 'closed' then raise exception 'finding_closed'; end if;
  if new.status = 'responded' and (old.status <> 'responded' or new.response is distinct from old.response) then
    if v_role not in ('admin', 'supervisor') and not public.is_platform_admin() then raise exception 'not_management'; end if;
    if old.created_by = auth.uid() then raise exception 'same_person'; end if;
    if new.response is null then raise exception 'response_required'; end if;
    new.responded_by := auth.uid(); new.responded_at := now();
  elsif new.status = 'closed' then
    if v_role <> 'auditor' and not public.is_platform_admin() and not (v_role = 'admin' and old.created_by = auth.uid()) then
      raise exception 'not_auditor';
    end if;
    if old.responded_by = auth.uid() then raise exception 'same_person'; end if;
    if new.closing_note is null then raise exception 'note_required'; end if;
    new.closed_by := auth.uid(); new.closed_at := now();
  elsif new.status = 'open' then
    -- The auditor sends an answer back as not enough
    if old.status = 'responded' and v_role <> 'auditor' and not public.is_platform_admin() then raise exception 'not_auditor'; end if;
  end if;
  if new.status = 'open' and old.status = 'open' and new.response is distinct from old.response then raise exception 'status_required'; end if;
  return new;
end;
$$;
drop trigger if exists audit_findings_check on public.audit_findings;
create trigger audit_findings_check before insert or update on public.audit_findings
  for each row execute procedure public.check_finding_change();

drop trigger if exists audit_audit_findings on public.audit_findings;
create trigger audit_audit_findings after insert or update or delete on public.audit_findings
  for each row execute procedure public.log_changes();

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

-- ============================================================
-- 29: email log
-- Each email the system sends is recorded once per item and stage, so the daily
-- reminder run never sends the same reminder twice (5 working days before a deadline,
-- the day before, and once when overdue). Only the server writes here (secret key);
-- the waqf's admin can read what was sent about their waqf.
-- No message bodies are stored, only what was sent, to how many people, and when.
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.email_log (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid references public.waqfs(id) on delete cascade,
  kind text not null check (kind in ('beneficiary_invite', 'request_answered', 'gaw_deadline', 'beneficiary_request_due')),
  ref_id uuid not null,
  stage text not null default 'once' check (stage in ('once', 'due_soon', 'due_tomorrow', 'overdue')),
  recipients int not null default 0 check (recipients >= 0),
  status text not null check (status in ('sent', 'skipped', 'failed')),
  sent_at timestamptz not null default now(),
  unique (kind, ref_id, stage)
);
create index if not exists email_log_waqf on public.email_log(waqf_id, sent_at desc);

alter table public.email_log enable row level security;
drop policy if exists "email log read" on public.email_log;
create policy "email log read" on public.email_log for select using (public.is_platform_admin() or public.is_waqf_admin(waqf_id));
revoke all on public.email_log from anon, authenticated;
grant select on public.email_log to authenticated;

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

-- ============================================================
-- 31: budgets and investments
-- 1) A budget line is edited while active and closed with a note. A closed budget can't
--    be edited, reopened, or charged new expenses.
-- 2) Income can be recorded against an investment, so its real income sits next to the
--    expected return that was typed in. The investment's valuation date is recorded.
-- 3) Budgets and investments are kept (R22): no deletes.
-- Run on the Masheed project only.
-- ============================================================

alter table public.budgets
  add column if not exists closed_at timestamptz,
  add column if not exists closed_note text check (closed_note is null or char_length(closed_note) between 3 and 1000);
alter table public.investments
  add column if not exists valuation_date date,
  add column if not exists exited_at date;
alter table public.transactions add column if not exists investment_id uuid references public.investments(id) on delete set null;

drop policy if exists "budgets delete" on public.budgets;
drop policy if exists "investments delete" on public.investments;
revoke delete on public.budgets, public.investments from anon, authenticated;

create or replace function public.check_budget_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'active'; new.closed_at := null; new.closed_note := null;
    return new;
  end if;
  if old.status = 'closed' then raise exception 'budget_closed'; end if;
  if new.status = 'closed' then
    if new.closed_note is null then raise exception 'note_required'; end if;
    new.closed_at := now();
  elsif new.status <> 'active' then
    raise exception 'status_invalid';
  end if;
  if new.allocated is not null and new.allocated < 0 then raise exception 'amount_invalid'; end if;
  return new;
end;
$$;
drop trigger if exists budgets_check on public.budgets;
create trigger budgets_check before insert or update on public.budgets
  for each row execute procedure public.check_budget_change();

create or replace function public.check_investment_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.valuation is not null and new.valuation < 0 then raise exception 'amount_invalid'; end if;
  if new.valuation_date is not null and new.valuation_date > public.riyadh_today() then raise exception 'date_in_future'; end if;
  if tg_op = 'UPDATE' then
    if old.status = 'exited' and new.status is distinct from old.status then raise exception 'investment_exited'; end if;
    if new.status = 'exited' and old.status <> 'exited' then new.exited_at := public.riyadh_today(); end if;
  end if;
  return new;
end;
$$;
drop trigger if exists investments_check on public.investments;
create trigger investments_check before insert or update on public.investments
  for each row execute procedure public.check_investment_change();

-- Transaction links: same waqf, no new charges to a closed budget, income only for investments
create or replace function public.check_transaction_links()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.budget_id is not null and not exists (select 1 from public.budgets where id = new.budget_id and waqf_id = new.waqf_id) then
    raise exception 'budget_other_waqf';
  end if;
  if new.budget_id is not null and (tg_op = 'INSERT' or new.budget_id is distinct from old.budget_id)
     and exists (select 1 from public.budgets where id = new.budget_id and status = 'closed') then
    raise exception 'budget_closed';
  end if;
  if new.bank_account_id is not null and not exists (select 1 from public.waqf_bank_accounts where id = new.bank_account_id and waqf_id = new.waqf_id) then
    raise exception 'account_other_waqf';
  end if;
  if new.investment_id is not null then
    if not exists (select 1 from public.investments where id = new.investment_id and waqf_id = new.waqf_id) then raise exception 'investment_other_waqf'; end if;
    if new.type <> 'income' then raise exception 'investment_income_only'; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists transactions_links on public.transactions;
create trigger transactions_links before insert or update of budget_id, bank_account_id, investment_id, waqf_id, type on public.transactions
  for each row execute procedure public.check_transaction_links();

-- ============================================================
-- 32: maintenance costs and the compliance score's history
-- 1) A maintenance task has a contractor, a person responsible (a member of the waqf)
--    and an estimated cost. Expenses can be recorded against a task, so its actual
--    cost comes from the ledger. Tasks are kept (R22): no deletes.
-- 2) The compliance score is saved once a day per waqf when it is worked out, so the
--    trend can be shown. Only the server writes it (secret key); the waqf reads it.
-- Run on the Masheed project only.
-- ============================================================

alter table public.maintenance_tasks
  add column if not exists contractor text check (contractor is null or char_length(contractor) <= 160),
  add column if not exists assignee_id uuid references public.profiles(id) on delete set null,
  add column if not exists estimated_cost numeric check (estimated_cost is null or estimated_cost >= 0);
alter table public.transactions add column if not exists task_id uuid references public.maintenance_tasks(id) on delete set null;

drop policy if exists "tasks delete" on public.maintenance_tasks;
revoke delete on public.maintenance_tasks from anon, authenticated;

create or replace function public.check_task_assignee()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.assignee_id is not null and not exists (
    select 1 from profiles where id = new.assignee_id and waqf_id = new.waqf_id
  ) then
    raise exception 'assignee_other_waqf';
  end if;
  return new;
end;
$$;
drop trigger if exists maintenance_tasks_assignee on public.maintenance_tasks;
create trigger maintenance_tasks_assignee before insert or update of assignee_id, waqf_id on public.maintenance_tasks
  for each row execute procedure public.check_task_assignee();

-- Transaction links (31) plus the task: an expense, on the waqf's own task
create or replace function public.check_transaction_links()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.budget_id is not null and not exists (select 1 from public.budgets where id = new.budget_id and waqf_id = new.waqf_id) then
    raise exception 'budget_other_waqf';
  end if;
  if new.budget_id is not null and (tg_op = 'INSERT' or new.budget_id is distinct from old.budget_id)
     and exists (select 1 from public.budgets where id = new.budget_id and status = 'closed') then
    raise exception 'budget_closed';
  end if;
  if new.bank_account_id is not null and not exists (select 1 from public.waqf_bank_accounts where id = new.bank_account_id and waqf_id = new.waqf_id) then
    raise exception 'account_other_waqf';
  end if;
  if new.investment_id is not null then
    if not exists (select 1 from public.investments where id = new.investment_id and waqf_id = new.waqf_id) then raise exception 'investment_other_waqf'; end if;
    if new.type <> 'income' then raise exception 'investment_income_only'; end if;
  end if;
  if new.task_id is not null then
    if not exists (select 1 from public.maintenance_tasks where id = new.task_id and waqf_id = new.waqf_id) then raise exception 'task_other_waqf'; end if;
    if new.type <> 'expense' then raise exception 'task_expense_only'; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists transactions_links on public.transactions;
create trigger transactions_links before insert or update of budget_id, bank_account_id, investment_id, task_id, waqf_id, type on public.transactions
  for each row execute procedure public.check_transaction_links();

-- Score history
create table if not exists public.compliance_snapshots (
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  taken_on date not null,
  regulatory numeric check (regulatory is null or regulatory between 0 and 100),
  maturity numeric check (maturity is null or maturity between 0 and 100),
  capped boolean not null default false,
  gaps int not null default 0 check (gaps >= 0),
  created_at timestamptz not null default now(),
  primary key (waqf_id, taken_on)
);
alter table public.compliance_snapshots enable row level security;
drop policy if exists "snapshots read" on public.compliance_snapshots;
create policy "snapshots read" on public.compliance_snapshots for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
revoke all on public.compliance_snapshots from anon, authenticated;
grant select on public.compliance_snapshots to authenticated;

-- ============================================================
-- 33: what a client agreed to, and the advice a consultation ended with
-- 1) A service request keeps which privacy policy (for a request) or terms (for a
--    direct purchase) the client accepted, and when. The time is set by the database,
--    never by the browser, and it can't be changed afterwards. New requests must carry it.
-- 2) A consultation is closed with the advice given and who gave it. Once answered it
--    is kept as it is, and consultations are no longer deleted.
-- Run on the Masheed project only.
-- ============================================================

alter table public.service_requests
  add column if not exists privacy_version text check (privacy_version is null or char_length(privacy_version) <= 20),
  add column if not exists terms_version text check (terms_version is null or char_length(terms_version) <= 20),
  add column if not exists consented_at timestamptz;

create or replace function public.check_request_consent()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.kind = 'request' and new.privacy_version is null then raise exception 'consent_required'; end if;
    if new.kind = 'direct' and new.terms_version is null then raise exception 'terms_required'; end if;
    new.consented_at := now();
    return new;
  end if;
  -- What was agreed stays as it was
  new.privacy_version := old.privacy_version;
  new.terms_version := old.terms_version;
  new.consented_at := old.consented_at;
  return new;
end;
$$;
drop trigger if exists service_requests_consent on public.service_requests;
create trigger service_requests_consent before insert or update on public.service_requests
  for each row execute procedure public.check_request_consent();

alter table public.consultations
  add column if not exists advice text check (advice is null or char_length(advice) <= 8000),
  add column if not exists advice_by text check (advice_by is null or char_length(advice_by) <= 160),
  add column if not exists answered_at timestamptz,
  add column if not exists answered_by uuid references public.profiles(id) on delete set null;

create or replace function public.check_consultation_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'under_review';
    new.advice := null; new.advice_by := null; new.answered_at := null; new.answered_by := null;
    return new;
  end if;
  if old.status = 'resolved' then raise exception 'consultation_answered'; end if;
  if new.status = 'resolved' then
    if char_length(coalesce(trim(new.advice), '')) < 3 then raise exception 'advice_required'; end if;
    new.answered_at := now(); new.answered_by := auth.uid();
  else
    new.advice := null; new.advice_by := null; new.answered_at := null; new.answered_by := null;
  end if;
  return new;
end;
$$;
drop trigger if exists consultations_check on public.consultations;
create trigger consultations_check before insert or update on public.consultations
  for each row execute procedure public.check_consultation_change();

drop policy if exists "consultations delete" on public.consultations;
revoke delete on public.consultations from anon, authenticated;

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

-- ============================================================
-- 36: a meeting is documented with its signed minutes
-- The signed minutes are uploaded to the document archive and attached to the meeting,
-- with the date they were signed and who signed them. A meeting can only be documented
-- once they are attached, and a documented meeting is then kept as it is: its title,
-- date, notes and minutes can't change. Meetings documented before this keep their status.
-- Run on the Masheed project only.
-- ============================================================

alter table public.meetings
  add column if not exists minutes_document_id uuid references public.documents(id) on delete set null,
  add column if not exists minutes_signed_on date,
  add column if not exists minutes_signatories text check (minutes_signatories is null or char_length(minutes_signatories) <= 300);

create or replace function public.check_meeting_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'documented' then
    if (new.status, new.title, new.committee, new.meeting_date, new.notes, new.minutes_document_id, new.minutes_signed_on, new.minutes_signatories)
       is distinct from (old.status, old.title, old.committee, old.meeting_date, old.notes, old.minutes_document_id, old.minutes_signed_on, old.minutes_signatories) then
      raise exception 'meeting_documented';
    end if;
    return new;
  end if;
  if new.minutes_document_id is not null and new.minutes_document_id is distinct from old.minutes_document_id
     and not exists (select 1 from documents where id = new.minutes_document_id and waqf_id = new.waqf_id and status = 'active') then
    raise exception 'minutes_other_waqf';
  end if;
  if new.status = 'documented' then
    if exists (select 1 from board_members where waqf_id = new.waqf_id and status = 'active')
       and not exists (select 1 from meeting_attendance where meeting_id = new.id) then
      raise exception 'attendance_missing';
    end if;
    if new.minutes_document_id is null or new.minutes_signed_on is null
       or char_length(coalesce(trim(new.minutes_signatories), '')) < 2 then
      raise exception 'minutes_missing';
    end if;
    if new.minutes_signed_on > public.riyadh_today() or new.minutes_signed_on < new.meeting_date then
      raise exception 'minutes_date_invalid';
    end if;
  end if;
  return new;
end;
$$;


-- ============================================================
-- 37: related parties to the 4th degree, and board members' relatives
-- Each related party now records its degree of kinship (1–4), or that it is a company.
-- - A nazir, a nazir's relative to the 2nd degree, or a company tied to them: the contract
--   is flagged as a related-party contract (R23: barred, disclose to GAW), as before.
-- - A relative in the 3rd or 4th degree, a board member, or a board member's relative:
--   the contract is flagged as a conflict of interest to disclose and record (G17).
-- Parties listed before this have no degree and keep being treated as R23 related parties.
-- Run on the Masheed project only.
-- ============================================================

alter table public.waqf_related_parties
  add column if not exists degree smallint check (degree is null or degree between 0 and 4),
  add column if not exists board_member_id uuid references public.board_members(id) on delete set null;
comment on column public.waqf_related_parties.degree is '0 = a company or entity tied to them, 1–4 = degree of kinship, null = listed before migration 37';

alter table public.contracts add column if not exists conflict_match text;

create or replace function public.flag_related_party()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  hit text;
  conflict text;
  cp text := lower(trim(new.counterparty));
begin
  -- R23: nazirs, their relatives to the 2nd degree, their companies (and parties with no degree)
  select m into hit from (
    select n.full_name || ' (ناظر)' as m from public.waqf_nazirs n
    where n.waqf_id = new.waqf_id and n.status = 'active'
      and ((new.counterparty_id is not null and n.national_id = new.counterparty_id) or lower(trim(n.full_name)) = cp)
    union all
    select r.full_name || ' (' || r.relation || ')' from public.waqf_related_parties r
    where r.waqf_id = new.waqf_id and r.status = 'active'
      and r.board_member_id is null and (r.degree is null or r.degree <= 2)
      and ((new.counterparty_id is not null and r.id_number = new.counterparty_id) or lower(trim(r.full_name)) = cp)
  ) x limit 1;

  -- G17: 3rd–4th degree relatives, board members and their relatives
  if hit is null then
    select m into conflict from (
      select b.full_name || ' (عضو ' || b.body || ')' as m from public.board_members b
      where b.waqf_id = new.waqf_id and b.status = 'active' and lower(trim(b.full_name)) = cp
      union all
      select r.full_name || ' (' || r.relation || ')' from public.waqf_related_parties r
      where r.waqf_id = new.waqf_id and r.status = 'active'
        and (r.board_member_id is not null or r.degree >= 3)
        and ((new.counterparty_id is not null and r.id_number = new.counterparty_id) or lower(trim(r.full_name)) = cp)
    ) y limit 1;
  end if;

  new.related_party := hit is not null;
  new.related_party_match := hit;
  new.conflict_match := conflict;
  return new;
end;
$$;

-- Re-check active contracts against the wider list
update public.contracts set counterparty = counterparty where status = 'active';


-- ============================================================
-- 38: each payout keeps the purpose (مصرف) its beneficiary was under when paid
-- So R06 can check every completed distribution: the share of it paid to each of the
-- deed's purposes against that purpose's share in the deed. Later changes to a
-- beneficiary's class don't rewrite what a past distribution paid.
-- Payouts made before this are filled in from each beneficiary's current class.
-- Run on the Masheed project only.
-- ============================================================

alter table public.distribution_payouts add column if not exists purpose_at_time text;

create or replace function public.stamp_payout_purpose()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select nullif(trim(b.beneficiary_class), '') into new.purpose_at_time
  from public.beneficiaries b where b.id = new.beneficiary_id;
  return new;
end;
$$;
drop trigger if exists distribution_payouts_purpose on public.distribution_payouts;
create trigger distribution_payouts_purpose before insert on public.distribution_payouts
  for each row execute procedure public.stamp_payout_purpose();

update public.distribution_payouts p
   set purpose_at_time = nullif(trim(b.beneficiary_class), '')
  from public.beneficiaries b
 where b.id = p.beneficiary_id and p.purpose_at_time is null;


-- ============================================================
-- 39: keep 10% of yield as the maintenance reserve before distributing (G06)
-- What can be distributed is now 90% of all yield income recorded, less what has
-- already been distributed. The other 10% stays with the waqf for maintenance.
-- A waqf that already distributed more than 90% can distribute again once new
-- yield brings it back above the line. Nothing already paid is changed.
-- Run on the Masheed project only.
-- ============================================================

create or replace function public.distribute_yield(p_amount numeric, p_waqf_id uuid)
returns uuid as $$
declare
  v_total_shares numeric;
  v_available numeric;
  v_dist_id uuid;
  v_paid numeric := 0;
  v_account uuid;
  b record;
  v_payout numeric;
begin
  -- Permission and waqf checks happen in execute_approval, the only caller.
  if p_waqf_id is null then raise exception 'لم يُحدَّد الوقف'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'المبلغ يجب أن يكون أكبر من صفر'; end if;

  -- Available yield = 90% of yield income (ri'a) - what has been paid out.
  -- The other 10% is kept as the maintenance reserve (G06).
  select round(coalesce(sum(amount) filter (where type = 'income' and is_yield), 0) * 0.90, 2)
       - coalesce(sum(amount) filter (where type = 'distribution'), 0)
    into v_available
    from public.transactions where waqf_id = p_waqf_id;
  if p_amount > v_available then
    raise exception 'المبلغ يتجاوز الريع المتاح للتوزيع بعد احتجاز 10%% للصيانة (% ر.س)', greatest(v_available, 0);
  end if;

  select total_shares into v_total_shares from public.waqfs where id = p_waqf_id;
  if coalesce(v_total_shares, 0) <= 0 then raise exception 'الوقف بدون أسهم (total_shares = 0)'; end if;

  insert into public.distributions (waqf_id, total_amount, status)
  values (p_waqf_id, p_amount, 'pending')
  returning id into v_dist_id;

  for b in
    select id, shares_owned from public.beneficiaries
    where waqf_id = p_waqf_id and status = 'active' and shares_owned > 0
  loop
    v_payout := round((b.shares_owned / v_total_shares) * p_amount, 2);
    insert into public.distribution_payouts (distribution_id, beneficiary_id, amount, shares_at_time)
    values (v_dist_id, b.id, v_payout, b.shares_owned);
    update public.beneficiaries set wallet_balance = wallet_balance + v_payout where id = b.id;
    v_paid := v_paid + v_payout;
  end loop;

  if v_paid <= 0 then raise exception 'لا يوجد مستفيدون نشطون لهم أسهم'; end if;

  select id into v_account from public.waqf_bank_accounts
  where waqf_id = p_waqf_id and status = 'active' order by (purpose = 'main') desc, created_at limit 1;

  -- Ledger shows what was actually paid; the rest stays in available yield
  insert into public.transactions (waqf_id, amount, type, category, is_yield, description, reference_no, bank_account_id)
  values (p_waqf_id, v_paid, 'distribution', 'distribution', false,
          'توزيع ريع على المستفيدين حسب الأسهم', 'DIST-' || v_dist_id::text, v_account);

  update public.distributions
     set status = 'completed', paid_amount = v_paid, unallocated_amount = p_amount - v_paid
   where id = v_dist_id;
  return v_dist_id;
end;
$$ language plpgsql security definer set search_path = public;
revoke all on function public.distribute_yield(numeric, uuid) from public, anon, authenticated;

-- ============================================================
-- 40: report filing register
-- Each year's financial statements and budget are recorded once approved: the approved report
-- from the document archive, the date, who approved it and the board meeting if any. For the
-- statements, the auditor and their licence (R19) and the filing with GAW (R21) are added as
-- they happen. The approval can't be changed once recorded, and a filed record is kept as it is;
-- a mistaken record is withdrawn by the waqf's admin and recorded again.
-- The compliance rules R18 to R21 read this register before falling back to evidence.
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.report_filings (
  id uuid primary key default gen_random_uuid(),
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  kind text not null check (kind in ('financial_statements', 'budget')),
  fiscal_year smallint not null check (fiscal_year between 2000 and 2100),
  document_id uuid not null references public.documents(id),
  approved_on date not null,
  approved_by text not null check (char_length(trim(approved_by)) between 2 and 200),
  meeting_id uuid references public.meetings(id) on delete set null,
  auditor_name text check (auditor_name is null or char_length(trim(auditor_name)) between 2 and 200),
  auditor_license text check (auditor_license is null or char_length(trim(auditor_license)) between 2 and 40),
  filed_on date,
  gaw_reference text check (gaw_reference is null or char_length(trim(gaw_reference)) between 3 and 80),
  status text not null default 'active' check (status in ('active', 'withdrawn')),
  withdrawn_reason text check (withdrawn_reason is null or char_length(withdrawn_reason) <= 500),
  created_by uuid references auth.users on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  -- The filing date and GAW reference go together, as do the auditor and the licence
  check ((filed_on is null) = (gaw_reference is null)),
  check ((auditor_name is null) = (auditor_license is null)),
  -- A budget is approved, not audited or filed
  check (kind = 'financial_statements' or (filed_on is null and auditor_name is null)),
  check (filed_on is null or filed_on >= approved_on)
);
create index if not exists report_filings_waqf on public.report_filings(waqf_id, kind, fiscal_year);
-- One active record per report and year
create unique index if not exists report_filings_one_active on public.report_filings(waqf_id, kind, fiscal_year) where status = 'active';

create or replace function public.check_report_filing()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if old.status = 'withdrawn' then raise exception 'report_withdrawn'; end if;
    -- The approval itself never changes
    if (new.waqf_id, new.kind, new.fiscal_year, new.document_id, new.approved_on, new.approved_by, new.meeting_id, new.created_by, new.created_at)
       is distinct from (old.waqf_id, old.kind, old.fiscal_year, old.document_id, old.approved_on, old.approved_by, old.meeting_id, old.created_by, old.created_at) then
      raise exception 'report_approval_locked';
    end if;
    -- Once filed with GAW, only withdrawal is possible
    if old.filed_on is not null
       and (new.auditor_name, new.auditor_license, new.filed_on, new.gaw_reference)
           is distinct from (old.auditor_name, old.auditor_license, old.filed_on, old.gaw_reference) then
      raise exception 'report_filed';
    end if;
    -- Only the waqf's admin withdraws a record
    if new.status = 'withdrawn' and not public.is_waqf_admin(new.waqf_id) then
      raise exception 'report_withdraw_admin';
    end if;
  else
    if new.status <> 'active' then raise exception 'report_withdrawn'; end if;
    if not exists (select 1 from documents where id = new.document_id and waqf_id = new.waqf_id and status = 'active') then
      raise exception 'document_other_waqf';
    end if;
    if new.meeting_id is not null and not exists (select 1 from meetings where id = new.meeting_id and waqf_id = new.waqf_id) then
      raise exception 'meeting_other_waqf';
    end if;
    if new.approved_on > public.riyadh_today() then raise exception 'report_date_future'; end if;
  end if;
  if new.filed_on is not null and new.filed_on > public.riyadh_today() then raise exception 'report_date_future'; end if;
  return new;
end;
$$;
revoke execute on function public.check_report_filing() from public, anon, authenticated;

drop trigger if exists report_filings_check on public.report_filings;
create trigger report_filings_check before insert or update on public.report_filings
  for each row execute procedure public.check_report_filing();

alter table public.report_filings enable row level security;
drop policy if exists "report filings read" on public.report_filings;
drop policy if exists "report filings insert" on public.report_filings;
drop policy if exists "report filings update" on public.report_filings;
create policy "report filings read" on public.report_filings for select
  using (public.is_platform_admin() or waqf_id = public.get_user_waqf_id());
-- The waqf's admin or supervisor records approvals and filings; withdrawal is checked above
create policy "report filings insert" on public.report_filings for insert
  with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor')));
create policy "report filings update" on public.report_filings for update
  using (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor')))
  with check (public.is_platform_admin() or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor')));

revoke all on public.report_filings from anon, authenticated;
grant select on public.report_filings to authenticated;
grant insert (waqf_id, kind, fiscal_year, document_id, approved_on, approved_by, meeting_id, auditor_name, auditor_license, filed_on, gaw_reference)
  on public.report_filings to authenticated;
grant update (auditor_name, auditor_license, filed_on, gaw_reference, status, withdrawn_reason) on public.report_filings to authenticated;

drop trigger if exists audit_report_filings on public.report_filings;
create trigger audit_report_filings after insert or update or delete on public.report_filings
  for each row execute procedure public.log_changes();

-- ============================================================
-- 41: Rulebook assistant usage log
-- Each question to the Rulebook assistant is logged before the model is called: who asked,
-- for which waqf, what kind of request and which rule. A trigger allows each user 30 requests
-- per Riyadh day, so a mistaken loop or a shared account can't run up the API bill. After the
-- answer, the server fills in the token counts and the outcome; nothing else changes.
-- The question text and the answer are not stored.
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.assistant_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  mode text not null check (mode in ('explain', 'gaps', 'draft', 'ask')),
  rule_code text check (rule_code is null or rule_code ~ '^[RG][0-9]{2}$'),
  status text not null default 'started' check (status in ('started', 'ok', 'refused', 'error')),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  created_at timestamptz not null default now()
);
create index if not exists assistant_requests_user_day on public.assistant_requests(user_id, created_at desc);
create index if not exists assistant_requests_waqf on public.assistant_requests(waqf_id, created_at desc);

create or replace function public.check_assistant_request()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.user_id is distinct from auth.uid() then raise exception 'assistant_not_owner'; end if;
    if new.status <> 'started' then raise exception 'assistant_status'; end if;
    -- One user's requests are counted one at a time, so two at once can't both take the last place
    perform pg_advisory_xact_lock(hashtext('assistant:' || new.user_id::text));
    if (select count(*) from assistant_requests
         where user_id = new.user_id
           and created_at >= ((public.riyadh_today())::timestamp at time zone 'Asia/Riyadh')) >= 30 then
      raise exception 'assistant_daily_limit';
    end if;
  else
    -- Only the outcome and the token counts are filled in, once
    if old.status <> 'started' then raise exception 'assistant_closed'; end if;
    if (new.user_id, new.waqf_id, new.mode, new.rule_code, new.created_at)
       is distinct from (old.user_id, old.waqf_id, old.mode, old.rule_code, old.created_at) then
      raise exception 'assistant_locked';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.check_assistant_request() from public, anon, authenticated;

drop trigger if exists assistant_requests_check on public.assistant_requests;
create trigger assistant_requests_check before insert or update on public.assistant_requests
  for each row execute procedure public.check_assistant_request();

alter table public.assistant_requests enable row level security;
drop policy if exists "assistant requests read" on public.assistant_requests;
drop policy if exists "assistant requests insert" on public.assistant_requests;
drop policy if exists "assistant requests update" on public.assistant_requests;
-- Each user sees their own; the waqf's admin and platform admins see the waqf's usage
create policy "assistant requests read" on public.assistant_requests for select
  using (user_id = auth.uid() or public.is_platform_admin() or public.is_waqf_admin(waqf_id));
-- Staff who can read the Rulebook (admin, supervisor, auditor) ask about their own waqf;
-- platform admins about any waqf
create policy "assistant requests insert" on public.assistant_requests for insert
  with check (user_id = auth.uid() and (public.is_platform_admin()
    or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor', 'auditor'))));
create policy "assistant requests update" on public.assistant_requests for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.assistant_requests from anon, authenticated;
grant select on public.assistant_requests to authenticated;
grant insert (waqf_id, mode, rule_code) on public.assistant_requests to authenticated;
grant update (status, input_tokens, output_tokens) on public.assistant_requests to authenticated;
