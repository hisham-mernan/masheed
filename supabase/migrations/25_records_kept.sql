-- ============================================================
-- 25: records that can't be lost (R22: records are kept 10 years and can be retrieved)
-- 1) Documents are archived with a reason, never deleted. New files go to a private
--    storage bucket (one folder per waqf) instead of being stored inside the row.
-- 2) The ledger, distributions, payouts, approvals and the audit log cannot be deleted.
--    An asset or beneficiary can be deleted only while nothing refers to it (a data-entry
--    mistake); once it has history it is kept and its status changed instead.
-- 3) Settling beneficiaries' balances records the bank transfer reference and date on
--    every payout it settles. Two ways round the maker-checker approval are closed:
--    the old settle_wallets() function, and updating payouts directly.
-- Run on the Masheed project only.
-- ============================================================

-- 1) DOCUMENTS
alter table public.documents
  add column if not exists status text not null default 'active',
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid references auth.users on delete set null,
  add column if not exists archive_reason text,
  add column if not exists storage_path text,
  add column if not exists file_size bigint,
  add column if not exists mime_type text;
alter table public.documents drop constraint if exists documents_status_check;
alter table public.documents add constraint documents_status_check check (status in ('active', 'archived'));
alter table public.documents drop constraint if exists documents_archive_reason_check;
alter table public.documents add constraint documents_archive_reason_check
  check ((status = 'active' and archive_reason is null) or (status = 'archived' and char_length(coalesce(archive_reason, '')) between 3 and 500));
alter table public.documents drop constraint if exists documents_storage_path_check;
alter table public.documents add constraint documents_storage_path_check
  check (storage_path is null or (char_length(storage_path) <= 400 and starts_with(storage_path, waqf_id::text || '/') and position('..' in storage_path) = 0));

drop policy if exists "docs delete" on public.documents;
drop policy if exists "docs update" on public.documents;
create policy "docs update" on public.documents for update
  using (public.is_waqf_admin(waqf_id)) with check (public.is_waqf_admin(waqf_id));
revoke delete, update on public.documents from anon, authenticated;
grant update (status, archive_reason) on public.documents to authenticated;

create or replace function public.check_document()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'active'; new.archive_reason := null; new.archived_at := null; new.archived_by := null;
    -- The file must already be in the waqf's own folder of the bucket
    if new.storage_path is not null and not exists (
      select 1 from storage.objects where bucket_id = 'waqf-docs' and name = new.storage_path
    ) then
      raise exception 'file_missing';
    end if;
  elsif new.status is distinct from old.status then
    if new.status = 'archived' then
      new.archived_at := now(); new.archived_by := auth.uid();
    else
      new.archived_at := null; new.archived_by := null; new.archive_reason := null;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists documents_check on public.documents;
create trigger documents_check before insert or update on public.documents
  for each row execute procedure public.check_document();

-- Private bucket, one folder per waqf: <waqf_id>/<random>/<file name>. Files are never replaced or removed.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('waqf-docs', 'waqf-docs', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "waqf docs read" on storage.objects;
drop policy if exists "waqf docs insert" on storage.objects;
create policy "waqf docs read" on storage.objects for select to authenticated
  using (bucket_id = 'waqf-docs' and (public.is_platform_admin() or (storage.foldername(name))[1] = public.get_user_waqf_id()::text));
create policy "waqf docs insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'waqf-docs' and (
    public.is_platform_admin()
    or ((storage.foldername(name))[1] = public.get_user_waqf_id()::text and public.my_role() in ('admin', 'supervisor'))));

-- 2) NO DELETES ON THE FINANCIAL RECORD
drop policy if exists "tx delete" on public.transactions;
revoke delete on public.transactions, public.distributions, public.distribution_payouts,
  public.approval_requests, public.audit_logs from anon, authenticated;

create or replace function public.guard_record_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'assets' then
    if exists (select 1 from transactions where asset_id = old.id)
       or exists (select 1 from documents where asset_id = old.id)
       or exists (select 1 from contracts where asset_id = old.id)
       or exists (select 1 from maintenance_tasks where asset_id = old.id)
       or exists (select 1 from listing_requests where asset_id = old.id) then
      raise exception 'has_records';
    end if;
  elsif tg_table_name = 'beneficiaries' then
    if exists (select 1 from distribution_payouts where beneficiary_id = old.id)
       or exists (select 1 from beneficiary_requests where beneficiary_id = old.id)
       or exists (select 1 from profiles where beneficiary_id = old.id)
       or coalesce(old.wallet_balance, 0) <> 0 then
      raise exception 'has_records';
    end if;
  end if;
  return old;
end;
$$;
drop trigger if exists assets_guard_delete on public.assets;
create trigger assets_guard_delete before delete on public.assets
  for each row execute procedure public.guard_record_delete();
drop trigger if exists beneficiaries_guard_delete on public.beneficiaries;
create trigger beneficiaries_guard_delete before delete on public.beneficiaries
  for each row execute procedure public.guard_record_delete();

-- 3) SETTLEMENT WITH A TRANSFER REFERENCE
alter table public.distribution_payouts
  add column if not exists transfer_ref text check (transfer_ref is null or char_length(transfer_ref) between 2 and 80),
  add column if not exists transferred_on date,
  add column if not exists settlement_id uuid references public.approval_requests(id);

-- Payouts change only through an approved settlement
drop policy if exists "payouts update" on public.distribution_payouts;
revoke update, insert on public.distribution_payouts from anon, authenticated;
revoke execute on function public.settle_wallets() from public, anon, authenticated;

drop function if exists public.execute_approval(uuid);
create or replace function public.execute_approval(p_id uuid, p_transfer_ref text default null, p_transfer_date date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_req public.approval_requests%rowtype;
  v_result jsonb;
  v_dist uuid;
  v_count integer;
  v_total numeric;
  v_ref text := nullif(trim(p_transfer_ref), '');
begin
  select * into v_req from public.approval_requests where id = p_id for update;
  if not found then raise exception 'الطلب غير موجود'; end if;

  if not (public.is_platform_admin() or v_req.waqf_id = public.get_user_waqf_id()) then
    raise exception 'غير مصرح: الطلب ليس ضمن وقفك';
  end if;
  if public.my_role() not in ('admin','supervisor') and not public.is_platform_admin() then
    raise exception 'غير مصرح: التنفيذ متاح للمدير والمشرف فقط';
  end if;
  if v_req.status = 'executed' then raise exception 'هذا الطلب نُفّذ بالفعل'; end if;
  if v_req.status <> 'approved' then
    raise exception 'لا يمكن التنفيذ قبل الاعتماد (الحالة الحالية: %)', v_req.status;
  end if;

  if v_req.type = 'distribute_yield' then
    v_dist := public.distribute_yield(v_req.amount, v_req.waqf_id);
    v_result := jsonb_build_object('distribution_id', v_dist);
  elsif v_req.type = 'settle_wallets' then
    -- The bank transfer has been made; its reference and date go on every payout it settles
    if v_ref is null or char_length(v_ref) not between 2 and 80 then raise exception 'transfer_ref_required'; end if;
    if p_transfer_date is null or p_transfer_date > public.riyadh_today() then raise exception 'transfer_date_invalid'; end if;
    if p_transfer_date < (v_req.decided_at at time zone 'Asia/Riyadh')::date - 30 then raise exception 'transfer_date_invalid'; end if;

    select count(*), coalesce(sum(p.amount), 0) into v_count, v_total
      from public.distribution_payouts p join public.distributions d on d.id = p.distribution_id
     where p.status = 'unpaid' and d.waqf_id = v_req.waqf_id;
    if v_count = 0 then raise exception 'nothing_to_settle'; end if;

    update public.distribution_payouts p
       set status = 'transferred', transfer_ref = v_ref, transferred_on = p_transfer_date, settlement_id = v_req.id
      from public.distributions d
     where p.distribution_id = d.id and p.status = 'unpaid' and d.waqf_id = v_req.waqf_id;

    update public.beneficiaries set wallet_balance = 0 where wallet_balance > 0 and waqf_id = v_req.waqf_id;

    v_result := jsonb_build_object('settled_payouts', v_count, 'total', v_total, 'transfer_ref', v_ref, 'transferred_on', p_transfer_date);
  else
    raise exception 'نوع طلب غير معروف: %', v_req.type;
  end if;

  update public.approval_requests
     set status = 'executed', executed_by = auth.uid(), executed_at = now(), result = v_result
   where id = p_id;
  return v_result;
end;
$$;
revoke all on function public.execute_approval(uuid, text, date) from public, anon;
grant execute on function public.execute_approval(uuid, text, date) to authenticated;
