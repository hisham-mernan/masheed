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
