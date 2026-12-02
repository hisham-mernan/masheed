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
