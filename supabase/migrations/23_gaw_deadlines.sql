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
