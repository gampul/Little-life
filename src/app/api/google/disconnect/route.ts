import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServer } from '../../../../lib/supabase_ssr';
import { revokeGoogleToken, sameOrigin } from '../../../../lib/googleCalendarServer';

/** 구글 캘린더 연결 끊기 — 구글 쪽 권한도 거두고 저장한 토큰을 지운다 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: '허용되지 않는 요청입니다' }, { status: 403 });
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: '로그인이 필요합니다' }, { status: 401 });

  const { data: row } = await supabase.from('google_calendar_tokens').select('refresh_token').eq('user_id', user.id).maybeSingle();
  if (row?.refresh_token) await revokeGoogleToken(row.refresh_token);
  const { error } = await supabase.from('google_calendar_tokens').delete().eq('user_id', user.id);
  if (error) return NextResponse.json({ error: '연결을 끊지 못했어요' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
