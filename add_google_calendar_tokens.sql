-- 구글 캘린더 연동: 사용자별 OAuth 토큰 (본인 행만 접근)
create table if not exists public.google_calendar_tokens (
  user_id uuid primary key references auth.users (id) on delete cascade,
  refresh_token text not null,
  access_token text,
  access_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.google_calendar_tokens enable row level security;

drop policy if exists "google_calendar_tokens_own" on public.google_calendar_tokens;
create policy "google_calendar_tokens_own" on public.google_calendar_tokens
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.google_calendar_tokens from anon;
