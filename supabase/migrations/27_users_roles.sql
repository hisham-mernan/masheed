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
