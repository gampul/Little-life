import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServer } from '../../../../lib/supabase_ssr';
import {
  GOOGLE_TZ,
  addDays,
  getGoogleAccessToken,
  googleConfig,
  googleFetch,
  isDate,
  parseEventInput,
  sameOrigin,
  shapeEvent,
  toGoogleEvent,
  type CalendarEvent,
} from '../../../../lib/googleCalendarServer';

/**
 * 구글 캘린더 일정
 *  GET    /api/google/events?from=YYYY-MM-DD&to=YYYY-MM-DD  → { configured, connected, events }
 *  POST   { title, date, endDate?, allDay, startTime?, endTime?, location?, description? }  → 기본 캘린더에 추가
 *  PATCH  { calendarId, eventId, ...위와 같음 }
 *  DELETE ?calendarId=&eventId=
 */

const MAX_CALENDARS = 20;
const MAX_PAGES = 4;

interface CalendarListEntry {
  id: string;
  summary?: string;
  summaryOverride?: string;
  backgroundColor?: string;
  accessRole?: string;
  primary?: boolean;
  selected?: boolean;
  deleted?: boolean;
}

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

  const token = await getGoogleAccessToken(supabase, user.id);
  if (!token) return json({ configured: true, connected: false, events: [] });

  // 구글 캘린더에서 보이게 해 둔 캘린더 모두 (+ 기본 캘린더)
  const listRes = await googleFetch(token, '/users/me/calendarList?maxResults=250');
  if (!listRes.ok) return json({ configured: true, connected: true, events: [], error: '캘린더 목록을 불러오지 못했어요' }, 502);
  const list = ((await listRes.json()) as { items?: CalendarListEntry[] }).items ?? [];
  const calendars = list.filter((c) => !c.deleted && (c.primary || c.selected)).slice(0, MAX_CALENDARS);

  const timeMin = `${from}T00:00:00+09:00`;
  const timeMax = `${addDays(to, 1)}T00:00:00+09:00`;
  let failed = 0;
  const perCalendar = await Promise.all(
    calendars.map(async (c) => {
      const cal = {
        id: c.id,
        name: c.summaryOverride || c.summary || '캘린더',
        color: c.backgroundColor ?? null,
        canEdit: c.accessRole === 'owner' || c.accessRole === 'writer',
      };
      const out: CalendarEvent[] = [];
      let pageToken = '';
      for (let page = 0; page < MAX_PAGES; page++) {
        const qs = new URLSearchParams({
          timeMin,
          timeMax,
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '250',
          timeZone: GOOGLE_TZ,
        });
        if (pageToken) qs.set('pageToken', pageToken);
        const res = await googleFetch(token, `/calendars/${encodeURIComponent(c.id)}/events?${qs}`);
        if (!res.ok) {
          failed += 1;
          break;
        }
        const body = (await res.json()) as { items?: Parameters<typeof shapeEvent>[0][]; nextPageToken?: string };
        for (const ev of body.items ?? []) {
          const shaped = shapeEvent(ev, cal);
          if (shaped) out.push(shaped);
        }
        if (!body.nextPageToken) break;
        pageToken = body.nextPageToken;
      }
      return out;
    }),
  );

  const events = perCalendar
    .flat()
    .sort(
      (a, b) =>
        a.startDate.localeCompare(b.startDate) ||
        Number(b.allDay) - Number(a.allDay) ||
        (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
        a.title.localeCompare(b.title, 'ko'),
    );
  return json({ configured: true, connected: true, events, partial: failed > 0 });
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
