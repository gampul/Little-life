-- 자산 계좌별 자산명 · 은행명 · 계좌번호 (계좌 편집 창에서 입력, 본인만 조회 — 기존 RLS 그대로)
alter table public.asset_category_mappings
  add column if not exists product_name text,
  add column if not exists bank_name text,
  add column if not exists account_number text;

comment on column public.asset_category_mappings.product_name is '자산명 (상품·종목 이름 등. 화면에 보이는 계좌 이름과 별개의 참고 정보)';
comment on column public.asset_category_mappings.bank_name is '은행·증권사·카드사 이름';
comment on column public.asset_category_mappings.account_number is '계좌번호 (자산 화면에서 계좌를 펼쳤을 때만 표시)';
