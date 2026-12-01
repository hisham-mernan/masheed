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
