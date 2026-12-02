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
