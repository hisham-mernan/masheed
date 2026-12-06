-- ============================================================
-- 41: Rulebook assistant usage log
-- Each question to the Rulebook assistant is logged before the model is called: who asked,
-- for which waqf, what kind of request and which rule. A trigger allows each user 30 requests
-- per Riyadh day, so a mistaken loop or a shared account can't run up the API bill. After the
-- answer, the server fills in the token counts and the outcome; nothing else changes.
-- The question text and the answer are not stored.
-- Run on the Masheed project only.
-- ============================================================

create table if not exists public.assistant_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  waqf_id uuid not null references public.waqfs(id) on delete cascade,
  mode text not null check (mode in ('explain', 'gaps', 'draft', 'ask')),
  rule_code text check (rule_code is null or rule_code ~ '^[RG][0-9]{2}$'),
  status text not null default 'started' check (status in ('started', 'ok', 'refused', 'error')),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  created_at timestamptz not null default now()
);
create index if not exists assistant_requests_user_day on public.assistant_requests(user_id, created_at desc);
create index if not exists assistant_requests_waqf on public.assistant_requests(waqf_id, created_at desc);

create or replace function public.check_assistant_request()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.user_id is distinct from auth.uid() then raise exception 'assistant_not_owner'; end if;
    if new.status <> 'started' then raise exception 'assistant_status'; end if;
    -- One user's requests are counted one at a time, so two at once can't both take the last place
    perform pg_advisory_xact_lock(hashtext('assistant:' || new.user_id::text));
    if (select count(*) from assistant_requests
         where user_id = new.user_id
           and created_at >= ((public.riyadh_today())::timestamp at time zone 'Asia/Riyadh')) >= 30 then
      raise exception 'assistant_daily_limit';
    end if;
  else
    -- Only the outcome and the token counts are filled in, once
    if old.status <> 'started' then raise exception 'assistant_closed'; end if;
    if (new.user_id, new.waqf_id, new.mode, new.rule_code, new.created_at)
       is distinct from (old.user_id, old.waqf_id, old.mode, old.rule_code, old.created_at) then
      raise exception 'assistant_locked';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.check_assistant_request() from public, anon, authenticated;

drop trigger if exists assistant_requests_check on public.assistant_requests;
create trigger assistant_requests_check before insert or update on public.assistant_requests
  for each row execute procedure public.check_assistant_request();

alter table public.assistant_requests enable row level security;
drop policy if exists "assistant requests read" on public.assistant_requests;
drop policy if exists "assistant requests insert" on public.assistant_requests;
drop policy if exists "assistant requests update" on public.assistant_requests;
-- Each user sees their own; the waqf's admin and platform admins see the waqf's usage
create policy "assistant requests read" on public.assistant_requests for select
  using (user_id = auth.uid() or public.is_platform_admin() or public.is_waqf_admin(waqf_id));
-- Staff who can read the Rulebook (admin, supervisor, auditor) ask about their own waqf;
-- platform admins about any waqf
create policy "assistant requests insert" on public.assistant_requests for insert
  with check (user_id = auth.uid() and (public.is_platform_admin()
    or (waqf_id = public.get_user_waqf_id() and public.my_role() in ('admin', 'supervisor', 'auditor'))));
create policy "assistant requests update" on public.assistant_requests for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.assistant_requests from anon, authenticated;
grant select on public.assistant_requests to authenticated;
grant insert (waqf_id, mode, rule_code) on public.assistant_requests to authenticated;
grant update (status, input_tokens, output_tokens) on public.assistant_requests to authenticated;
