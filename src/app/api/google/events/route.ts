import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServer } from '../../../../lib/supabase_ssr';
import {
  GOOGLE_TZ,
  addDays,
  getGoogleAccessToken,
  googleConfig,
  googleFetch,
  isDate,
  listCalendarEvents,
  parseEventInput,
  sameOrigin,
  toGoogleEvent,
} from '../../../../lib/googleCalendarServer';

/**
 * 구글 캘린더 일정
 *  GET    /api/google/events?from=YYYY-MM-DD&to=YYYY-MM-DD  → { configured, connected, events }
 *  POST   { title, date, endDate?, allDay, startTime?, endTime?, location?, description? }  → 기본 캘린더에 추가
 *  PATCH  { calendarId, eventId, ...위와 같음 }
 *  DELETE ?calendarId=&eventId=
 */

async function auth() {
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'cache-control': 'private, no-store' } });

export async function GET(req: NextRequest) {
  const { supabase, user } = await auth();
  if (!user) return json({ error: '로그인이 필요합니다' }, 401);
  if (!googleConfig()) return json({ configured: false, connected: false, events: [] });

  const from = req.nextUrl.searchParams.get('from');
  const to = req.nextUrl.searchParams.get('to');
  if (!isDate(from) || !isDate(to) || to < from || addDays(from, 100) < to) return json({ error: '기간이 올바르지 않아요' }, 400);

  const result = await listCalendarEvents(supabase, user.id, from, to);
  if (result.status === 'not_connected') return json({ configured: true, connected: false, events: [] });
  if (result.status === 'list_failed') return json({ configured: true, connected: true, events: [], error: '캘린더 목록을 불러오지 못했어요' }, 502);
  return json({ configured: true, connected: true, events: result.events, partial: result.partial });
}

async function mutate(req: NextRequest, method: 'POST' | 'PATCH') {
  if (!sameOrigin(req)) return json({ error: '허용되지 않는 요청입니다' }, 403);
  const { supabase, user } = await auth();
  if (!user) return json({ error: '로그인이 필요합니다' }, 401);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const input = parseEventInput(body);
  if (typeof input === 'string') return json({ error: input }, 400);

  const token = await getGoogleAccessToken(supabase, user.id);
  if (!token) return json({ error: '구글 캘린더를 다시 연결해 주세요', connected: false }, 409);

  let path = '/calendars/primary/events';
  if (method === 'PATCH') {
    const calendarId = typeof body?.calendarId === 'string' ? body.calendarId : '';
    const eventId = typeof body?.eventId === 'string' ? body.eventId : '';
    if (!calendarId || !eventId) return json({ error: '고칠 일정을 찾지 못했어요' }, 400);
    path = `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  }
  const res = await googleFetch(token, path, { method, body: JSON.stringify(toGoogleEvent(input)) });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error('구글 캘린더 일정 저장 실패:', res.status, detail.slice(0, 300));
    const msg = res.status === 403 ? '이 일정은 고칠 권한이 없어요' : res.status === 404 || res.status === 410 ? '이미 지워진 일정이에요' : '구글 캘린더에 저장하지 못했어요';
    return json({ error: msg }, 502);
  }
  return json({ ok: true });
}

export const POST = (req: NextRequest) => mutate(req, 'POST');
export const PATCH = (req: NextRequest) => mutate(req, 'PATCH');

export async function DELETE(req: NextRequest) {
  if (!sameOrigin(req)) return json({ error: '허용되지 않는 요청입니다' }, 403);
  const { supabase, user } = await auth();
  if (!user) return json({ error: '로그인이 필요합니다' }, 401);
  const calendarId = req.nextUrl.searchParams.get('calendarId');
  const eventId = req.nextUrl.searchParams.get('eventId');
  if (!calendarId || !eventId) return json({ error: '지울 일정을 찾지 못했어요' }, 400);

  const token = await getGoogleAccessToken(supabase, user.id);
  if (!token) return json({ error: '구글 캘린더를 다시 연결해 주세요', connected: false }, 409);

  const res = await googleFetch(token, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
  // 이미 지워진 일정(404·410)도 지운 것으로 본다
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    return json({ error: res.status === 403 ? '이 일정은 지울 권한이 없어요' : '구글 캘린더에서 지우지 못했어요' }, 502);
  }
  return json({ ok: true });
}
