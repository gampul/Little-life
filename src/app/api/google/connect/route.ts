import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServer } from '../../../../lib/supabase_ssr';
import { GOOGLE_SCOPES, GOOGLE_STATE_COOKIE, googleConfig, googleRedirectUri } from '../../../../lib/googleCalendarServer';

/** 구글 캘린더 연결 시작 — 구글 동의 화면으로 보낸다 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(`${origin}/daily?gcal=login`);

  const cfg = googleConfig();
  if (!cfg) return NextResponse.redirect(`${origin}/daily?gcal=not_configured`);

  const state = randomBytes(24).toString('hex');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: googleRedirectUri(origin),
    response_type: 'code',
    scope: GOOGLE_SCOPES,
    access_type: 'offline',
    // 다시 연결할 때도 refresh token 을 받도록
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  }).toString();

  const res = NextResponse.redirect(url.toString());
  res.cookies.set(GOOGLE_STATE_COOKIE, state, {
    httpOnly: true,
    secure: origin.startsWith('https://'),
    sameSite: 'lax',
    path: '/api/google',
    maxAge: 600,
  });
  return res;
}
