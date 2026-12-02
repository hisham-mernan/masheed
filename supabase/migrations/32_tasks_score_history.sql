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
