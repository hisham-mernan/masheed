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
