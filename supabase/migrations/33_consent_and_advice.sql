-- ============================================================
-- 33: what a client agreed to, and the advice a consultation ended with
-- 1) A service request keeps which privacy policy (for a request) or terms (for a
--    direct purchase) the client accepted, and when. The time is set by the database,
--    never by the browser, and it can't be changed afterwards. New requests must carry it.
-- 2) A consultation is closed with the advice given and who gave it. Once answered it
--    is kept as it is, and consultations are no longer deleted.
-- Run on the Masheed project only.
-- ============================================================

alter table public.service_requests
  add column if not exists privacy_version text check (privacy_version is null or char_length(privacy_version) <= 20),
  add column if not exists terms_version text check (terms_version is null or char_length(terms_version) <= 20),
  add column if not exists consented_at timestamptz;

create or replace function public.check_request_consent()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.kind = 'request' and new.privacy_version is null then raise exception 'consent_required'; end if;
    if new.kind = 'direct' and new.terms_version is null then raise exception 'terms_required'; end if;
    new.consented_at := now();
    return new;
  end if;
  -- What was agreed stays as it was
  new.privacy_version := old.privacy_version;
  new.terms_version := old.terms_version;
  new.consented_at := old.consented_at;
  return new;
end;
$$;
drop trigger if exists service_requests_consent on public.service_requests;
create trigger service_requests_consent before insert or update on public.service_requests
  for each row execute procedure public.check_request_consent();

alter table public.consultations
  add column if not exists advice text check (advice is null or char_length(advice) <= 8000),
  add column if not exists advice_by text check (advice_by is null or char_length(advice_by) <= 160),
  add column if not exists answered_at timestamptz,
  add column if not exists answered_by uuid references public.profiles(id) on delete set null;

create or replace function public.check_consultation_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'under_review';
    new.advice := null; new.advice_by := null; new.answered_at := null; new.answered_by := null;
    return new;
  end if;
  if old.status = 'resolved' then raise exception 'consultation_answered'; end if;
  if new.status = 'resolved' then
    if char_length(coalesce(trim(new.advice), '')) < 3 then raise exception 'advice_required'; end if;
    new.answered_at := now(); new.answered_by := auth.uid();
  else
    new.advice := null; new.advice_by := null; new.answered_at := null; new.answered_by := null;
  end if;
  return new;
end;
$$;
drop trigger if exists consultations_check on public.consultations;
create trigger consultations_check before insert or update on public.consultations
  for each row execute procedure public.check_consultation_change();

drop policy if exists "consultations delete" on public.consultations;
revoke delete on public.consultations from anon, authenticated;
