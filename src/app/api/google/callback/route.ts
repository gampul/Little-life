import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServer } from '../../../../lib/supabase_ssr';
import { GOOGLE_STATE_COOKIE, exchangeCode } from '../../../../lib/googleCalendarServer';

/** 구글 동의 화면에서 돌아오는 곳 — 코드를 토큰으로 바꿔 저장한다 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const done = (result: string) => {
    const res = NextResponse.redirect(`${origin}/daily?gcal=${result}`);
    res.cookies.set(GOOGLE_STATE_COOKIE, '', { path: '/api/google', maxAge: 0 });
    return res;
  };

  const params = req.nextUrl.searchParams;
  if (params.get('error')) return done('denied');
  const code = params.get('code');
  const state = params.get('state');
  const expected = req.cookies.get(GOOGLE_STATE_COOKIE)?.value;
  if (!code || !state || !expected || state !== expected) return done('error');

  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return done('login');

  const token = await exchangeCode(code, origin);
  if (!token.access_token) return done('error');

  const fresh = {
    access_token: token.access_token,
    access_expires_at: new Date(Date.now() + (token.expires_in ?? 3600) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  };
  let failed: string | null = null;
  if (token.refresh_token) {
    const { error } = await supabase
      .from('google_calendar_tokens')
      .upsert({ user_id: user.id, refresh_token: token.refresh_token, ...fresh }, { onConflict: 'user_id' });
    failed = error?.message ?? null;
  } else {
    // refresh token 이 안 오면(드묾) 예전에 저장한 행이 있어야 한다
    const { data, error } = await supabase.from('google_calendar_tokens').update(fresh).eq('user_id', user.id).select('user_id');
    failed = error?.message ?? (data && data.length > 0 ? null : 'no stored refresh token');
  }
  if (failed) {
    console.error('구글 캘린더 토큰 저장 실패:', failed);
    return done('error');
  }
  return done('connected');
}
