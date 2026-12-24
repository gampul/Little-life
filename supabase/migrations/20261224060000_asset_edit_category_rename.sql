-- 자산 계좌별 메모 · 합계 반영 여부 + 계좌 이름 변경 / 수입·지출 분류 이름 변경 함수

-- 1) 계좌별 메모, 합계 반영 여부
alter table public.asset_category_mappings
  add column if not exists memo text,
  add column if not exists include_in_total boolean not null default true;

comment on column public.asset_category_mappings.memo is '계좌 메모 (자산 화면 계좌 이름 아래 표시)';
comment on column public.asset_category_mappings.include_in_total is '합계 반영 여부. false 면 자산 화면·통계·AI 의 자산/부채/순자산에서 제외';

-- 2) 계좌 이름 변경 — 거래(출금·입금 계좌), 계좌 설정, 확인 대기 알림을 한 번에. 본인 데이터만 (RLS + auth.uid())
create or replace function public.rename_asset(p_old text, p_new text)
returns integer
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_new text := btrim(coalesce(p_new, ''));
  v_a integer;
  v_b integer;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_old is null or v_new = '' then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  if v_new = p_old then
    return 0;
  end if;
  -- 이미 있는 계좌 이름으로는 바꾸지 않음 (두 계좌의 거래가 섞여 되돌릴 수 없게 됨)
  if exists (select 1 from transactions where user_id = v_uid and (asset = v_new or transfer_asset = v_new)) then
    raise exception 'asset_exists' using errcode = '23505';
  end if;

  update transactions set asset = v_new where user_id = v_uid and asset = p_old;
  get diagnostics v_a = row_count;
  update transactions set transfer_asset = v_new where user_id = v_uid and transfer_asset = p_old;
  get diagnostics v_b = row_count;

  delete from asset_category_mappings where user_id = v_uid and asset_name = v_new;
  update asset_category_mappings set asset_name = v_new, updated_at = now() where user_id = v_uid and asset_name = p_old;
  update pending_transactions set sender = v_new where user_id = v_uid and status = 'pending' and sender = p_old;

  return v_a + v_b;
end;
$$;

-- 3) 수입·지출 분류 이름 변경 — p_old_sub 가 없으면 분류, 있으면 그 분류의 세부 분류.
--    이미 있는 이름으로 바꾸면 두 분류가 합쳐짐 (화면에서 먼저 확인받음)
create or replace function public.rename_transaction_category(
  p_type text,
  p_old text,
  p_new text,
  p_old_sub text default null,
  p_new_sub text default null
)
returns integer
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_new text;
  v_n integer;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_type not in ('수입', '지출') or p_old is null then
    raise exception 'invalid_argument' using errcode = '22023';
  end if;

  if p_old_sub is null then
    v_new := btrim(coalesce(p_new, ''));
    if v_new = '' then
      raise exception 'invalid_name' using errcode = '22023';
    end if;
    if p_old in ('자산이체', '잔액수정') or v_new in ('자산이체', '잔액수정') then
      raise exception 'reserved_category' using errcode = '22023';
    end if;
    update transactions set category = v_new
      where user_id = v_uid and transaction_type = p_type and category = p_old;
    get diagnostics v_n = row_count;
    update pending_transactions set category = v_new
      where user_id = v_uid and status = 'pending' and category = p_old;
  else
    v_new := btrim(coalesce(p_new_sub, ''));
    if v_new = '' then
      raise exception 'invalid_name' using errcode = '22023';
    end if;
    update transactions set sub_category = v_new
      where user_id = v_uid and transaction_type = p_type and category = p_old and sub_category = p_old_sub;
    get diagnostics v_n = row_count;
  end if;

  return v_n;
end;
$$;

-- 4) 분류 목록 — 수입·지출 거래에서 쓰인 분류·세부 분류와 건수 (분류 관리 화면용)
create or replace function public.get_transaction_category_counts()
returns table (transaction_type text, category text, sub_category text, tx_count bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select t.transaction_type::text, t.category::text, t.sub_category::text, count(*)
  from transactions t
  where t.user_id = auth.uid() and t.transaction_type in ('수입', '지출') and t.category is not null
  group by 1, 2, 3;
$$;

revoke all on function public.rename_asset(text, text) from public, anon;
revoke all on function public.rename_transaction_category(text, text, text, text, text) from public, anon;
revoke all on function public.get_transaction_category_counts() from public, anon;
grant execute on function public.rename_asset(text, text) to authenticated;
grant execute on function public.rename_transaction_category(text, text, text, text, text) to authenticated;
grant execute on function public.get_transaction_category_counts() to authenticated;
