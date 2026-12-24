-- 자산 설정: 계좌별 숨김 + 그룹 안 순서
-- asset_category_mappings 는 계좌(asset_name)당 한 줄(user_id, asset_name unique). 그룹을 정하지 않은 계좌도
-- category_id = null 인 줄로 숨김·순서를 기억한다.
alter table public.asset_category_mappings
  add column if not exists is_hidden boolean not null default false,
  add column if not exists sort_order integer;

comment on column public.asset_category_mappings.is_hidden is '자산 화면 목록에서 숨김 (합계에는 포함)';
comment on column public.asset_category_mappings.sort_order is '그룹 안 순서 (작을수록 위). null = 정하지 않음(금액 큰 순)';
