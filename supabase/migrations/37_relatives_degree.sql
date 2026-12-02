-- ============================================================
-- 37: related parties to the 4th degree, and board members' relatives
-- Each related party now records its degree of kinship (1–4), or that it is a company.
-- - A nazir, a nazir's relative to the 2nd degree, or a company tied to them: the contract
--   is flagged as a related-party contract (R23: barred, disclose to GAW), as before.
-- - A relative in the 3rd or 4th degree, a board member, or a board member's relative:
--   the contract is flagged as a conflict of interest to disclose and record (G17).
-- Parties listed before this have no degree and keep being treated as R23 related parties.
-- Run on the Masheed project only.
-- ============================================================

alter table public.waqf_related_parties
  add column if not exists degree smallint check (degree is null or degree between 0 and 4),
  add column if not exists board_member_id uuid references public.board_members(id) on delete set null;
comment on column public.waqf_related_parties.degree is '0 = a company or entity tied to them, 1–4 = degree of kinship, null = listed before migration 37';

alter table public.contracts add column if not exists conflict_match text;

create or replace function public.flag_related_party()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  hit text;
  conflict text;
  cp text := lower(trim(new.counterparty));
begin
  -- R23: nazirs, their relatives to the 2nd degree, their companies (and parties with no degree)
  select m into hit from (
    select n.full_name || ' (ناظر)' as m from public.waqf_nazirs n
    where n.waqf_id = new.waqf_id and n.status = 'active'
      and ((new.counterparty_id is not null and n.national_id = new.counterparty_id) or lower(trim(n.full_name)) = cp)
    union all
    select r.full_name || ' (' || r.relation || ')' from public.waqf_related_parties r
    where r.waqf_id = new.waqf_id and r.status = 'active'
      and r.board_member_id is null and (r.degree is null or r.degree <= 2)
      and ((new.counterparty_id is not null and r.id_number = new.counterparty_id) or lower(trim(r.full_name)) = cp)
  ) x limit 1;

  -- G17: 3rd–4th degree relatives, board members and their relatives
  if hit is null then
    select m into conflict from (
      select b.full_name || ' (عضو ' || b.body || ')' as m from public.board_members b
      where b.waqf_id = new.waqf_id and b.status = 'active' and lower(trim(b.full_name)) = cp
      union all
      select r.full_name || ' (' || r.relation || ')' from public.waqf_related_parties r
      where r.waqf_id = new.waqf_id and r.status = 'active'
        and (r.board_member_id is not null or r.degree >= 3)
        and ((new.counterparty_id is not null and r.id_number = new.counterparty_id) or lower(trim(r.full_name)) = cp)
    ) y limit 1;
  end if;

  new.related_party := hit is not null;
  new.related_party_match := hit;
  new.conflict_match := conflict;
  return new;
end;
$$;

-- Re-check active contracts against the wider list
update public.contracts set counterparty = counterparty where status = 'active';
