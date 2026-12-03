-- ============================================================
-- 38: each payout keeps the purpose (مصرف) its beneficiary was under when paid
-- So R06 can check every completed distribution: the share of it paid to each of the
-- deed's purposes against that purpose's share in the deed. Later changes to a
-- beneficiary's class don't rewrite what a past distribution paid.
-- Payouts made before this are filled in from each beneficiary's current class.
-- Run on the Masheed project only.
-- ============================================================

alter table public.distribution_payouts add column if not exists purpose_at_time text;

create or replace function public.stamp_payout_purpose()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select nullif(trim(b.beneficiary_class), '') into new.purpose_at_time
  from public.beneficiaries b where b.id = new.beneficiary_id;
  return new;
end;
$$;
drop trigger if exists distribution_payouts_purpose on public.distribution_payouts;
create trigger distribution_payouts_purpose before insert on public.distribution_payouts
  for each row execute procedure public.stamp_payout_purpose();

update public.distribution_payouts p
   set purpose_at_time = nullif(trim(b.beneficiary_class), '')
  from public.beneficiaries b
 where b.id = p.beneficiary_id and p.purpose_at_time is null;
