-- ============================================================
-- 39: keep 10% of yield as the maintenance reserve before distributing (G06)
-- What can be distributed is now 90% of all yield income recorded, less what has
-- already been distributed. The other 10% stays with the waqf for maintenance.
-- A waqf that already distributed more than 90% can distribute again once new
-- yield brings it back above the line. Nothing already paid is changed.
-- Run on the Masheed project only.
-- ============================================================

create or replace function public.distribute_yield(p_amount numeric, p_waqf_id uuid)
returns uuid as $$
declare
  v_total_shares numeric;
  v_available numeric;
  v_dist_id uuid;
  v_paid numeric := 0;
  v_account uuid;
  b record;
  v_payout numeric;
begin
  -- Permission and waqf checks happen in execute_approval, the only caller.
  if p_waqf_id is null then raise exception 'لم يُحدَّد الوقف'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'المبلغ يجب أن يكون أكبر من صفر'; end if;

  -- Available yield = 90% of yield income (ri'a) - what has been paid out.
  -- The other 10% is kept as the maintenance reserve (G06).
  select round(coalesce(sum(amount) filter (where type = 'income' and is_yield), 0) * 0.90, 2)
       - coalesce(sum(amount) filter (where type = 'distribution'), 0)
    into v_available
    from public.transactions where waqf_id = p_waqf_id;
  if p_amount > v_available then
    raise exception 'المبلغ يتجاوز الريع المتاح للتوزيع بعد احتجاز 10%% للصيانة (% ر.س)', greatest(v_available, 0);
  end if;

  select total_shares into v_total_shares from public.waqfs where id = p_waqf_id;
  if coalesce(v_total_shares, 0) <= 0 then raise exception 'الوقف بدون أسهم (total_shares = 0)'; end if;

  insert into public.distributions (waqf_id, total_amount, status)
  values (p_waqf_id, p_amount, 'pending')
  returning id into v_dist_id;

  for b in
    select id, shares_owned from public.beneficiaries
    where waqf_id = p_waqf_id and status = 'active' and shares_owned > 0
  loop
    v_payout := round((b.shares_owned / v_total_shares) * p_amount, 2);
    insert into public.distribution_payouts (distribution_id, beneficiary_id, amount, shares_at_time)
    values (v_dist_id, b.id, v_payout, b.shares_owned);
    update public.beneficiaries set wallet_balance = wallet_balance + v_payout where id = b.id;
    v_paid := v_paid + v_payout;
  end loop;

  if v_paid <= 0 then raise exception 'لا يوجد مستفيدون نشطون لهم أسهم'; end if;

  select id into v_account from public.waqf_bank_accounts
  where waqf_id = p_waqf_id and status = 'active' order by (purpose = 'main') desc, created_at limit 1;

  -- Ledger shows what was actually paid; the rest stays in available yield
  insert into public.transactions (waqf_id, amount, type, category, is_yield, description, reference_no, bank_account_id)
  values (p_waqf_id, v_paid, 'distribution', 'distribution', false,
          'توزيع ريع على المستفيدين حسب الأسهم', 'DIST-' || v_dist_id::text, v_account);

  update public.distributions
     set status = 'completed', paid_amount = v_paid, unallocated_amount = p_amount - v_paid
   where id = v_dist_id;
  return v_dist_id;
end;
$$ language plpgsql security definer set search_path = public;
revoke all on function public.distribute_yield(numeric, uuid) from public, anon, authenticated;
