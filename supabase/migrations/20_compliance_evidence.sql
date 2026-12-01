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
