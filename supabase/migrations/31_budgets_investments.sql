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
