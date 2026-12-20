import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 구글 캘린더 연동 — 서버 전용 도우미.
 * 토큰은 google_calendar_tokens 테이블(본인 행만 RLS)에 두고, API 라우트에서만 구글을 호출한다.
 * 환경변수: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
 */

export const GOOGLE_TZ = 'Asia/Seoul';
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
].join(' ');
export const GOOGLE_STATE_COOKIE = 'gcal_oauth_state';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

export function googleConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export const googleRedirectUri = (origin: string) => `${origin}/api/google/callback`;

/** 같은 사이트에서 온 요청인지 (쓰기 요청용) */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true; // 같은 출처의 GET·일부 브라우저는 Origin 을 안 보냄
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
}

export async function exchangeCode(code: string, origin: string): Promise<TokenResponse> {
  const cfg = googleConfig();
  if (!cfg) return { error: 'not_configured' };
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: googleRedirectUri(origin),
      grant_type: 'authorization_code',
    }),
  });
  return (await res.json().catch(() => ({ error: 'bad_response' }))) as TokenResponse;
}

/** 쓸 수 있는 액세스 토큰. 연결이 없거나 끊겼으면 null (끊긴 연결은 지운다) */
export async function getGoogleAccessToken(supabase: SupabaseClient, userId: string): Promise<string | null> {
  const cfg = googleConfig();
  if (!cfg) return null;
  const { data: row } = await supabase
    .from('google_calendar_tokens')
    .select('refresh_token, access_token, access_expires_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (!row?.refresh_token) return null;

  const expires = row.access_expires_at ? new Date(row.access_expires_at).getTime() : 0;
  if (row.access_token && expires - Date.now() > 60_000) return row.access_token;

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: row.refresh_token,
      grant_type: 'refresh_token',
    }),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !json.access_token) {
    // 사용자가 구글에서 권한을 거뒀거나 토큰이 만료됨 → 다시 연결해야 함
    if (json.error === 'invalid_grant') {
      await supabase.from('google_calendar_tokens').delete().eq('user_id', userId);
    }
    return null;
  }
  await supabase
    .from('google_calendar_tokens')
    .update({
      access_token: json.access_token,
      access_expires_at: new Date(Date.now() + (json.expires_in ?? 3600) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId);
  return json.access_token;
}

export async function googleFetch(token: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    cache: 'no-store',
  });
}

export async function revokeGoogleToken(token: string): Promise<void> {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  }).catch(() => undefined);
}

// ── 날짜 ────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isDate = (v: unknown): v is string => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export const isTime = (v: unknown): v is string => typeof v === 'string' && TIME_RE.test(v);

export const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const kstParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: GOOGLE_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
/** ISO 시각 → 한국 시간의 날짜·시:분 */
export function toKst(iso: string): { date: string; time: string } {
  const p = Object.fromEntries(kstParts.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

// ── 일정 모양 ───────────────────────────────────────────────────────────

export interface CalendarEvent {
  id: string;
  calendarId: string;
  calendarName: string;
  color: string | null;
  title: string;
  /** 한국 시간 기준, 끝 날짜 포함 */
  startDate: string;
  endDate: string;
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  description: string | null;
  canEdit: boolean;
  recurring: boolean;
  htmlLink: string | null;
}

interface GoogleEvent {
  id: string;
  status?: string;
  summary?: string;
  location?: string;
  description?: string;
  htmlLink?: string;
  recurringEventId?: string;
  eventType?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
}

export function shapeEvent(
  ev: GoogleEvent,
  cal: { id: string; name: string; color: string | null; canEdit: boolean },
): CalendarEvent | null {
  if (ev.status === 'cancelled' || !ev.start) return null;
  let startDate: string;
  let endDate: string;
  let startTime: string | null = null;
  let endTime: string | null = null;
  const allDay = !!ev.start.date;
  if (allDay) {
    startDate = ev.start.date!;
    // 구글의 종일 일정 끝 날짜는 다음 날(제외) → 포함 날짜로
    endDate = ev.end?.date ? addDays(ev.end.date, -1) : startDate;
    if (endDate < startDate) endDate = startDate;
  } else if (ev.start.dateTime) {
    const s = toKst(ev.start.dateTime);
    const e = ev.end?.dateTime ? toKst(ev.end.dateTime) : s;
    startDate = s.date;
    startTime = s.time;
    endTime = e.time;
    // 자정에 끝나는 일정은 전날까지로 본다
    endDate = e.date > s.date && e.time === '00:00' ? addDays(e.date, -1) : e.date;
  } else {
    return null;
  }
  return {
    id: ev.id,
    calendarId: cal.id,
    calendarName: cal.name,
    color: cal.color,
    title: ev.summary?.trim() || '(제목 없음)',
    startDate,
    endDate,
    allDay,
    startTime,
    endTime,
    location: ev.location?.trim() || null,
    description: ev.description?.trim() || null,
    // 생일·근무 장소 같은 특수 일정은 구글 캘린더에서만 고칠 수 있다
    canEdit: cal.canEdit && (!ev.eventType || ev.eventType === 'default'),
    recurring: !!ev.recurringEventId,
    htmlLink: ev.htmlLink ?? null,
  };
}

export interface EventInput {
  title: string;
  date: string;
  endDate: string;
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
  location: string;
  description: string;
}

/** 요청 본문 검사 → 입력값 또는 오류 문구 */
export function parseEventInput(body: unknown): EventInput | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title) return '제목을 입력해 주세요';
  if (title.length > 300) return '제목이 너무 길어요';
  if (!isDate(b.date)) return '날짜가 올바르지 않아요';
  const endDate = isDate(b.endDate) && b.endDate >= b.date ? b.endDate : b.date;
  const allDay = b.allDay !== false;
  let startTime: string | null = null;
  let endTime: string | null = null;
  if (!allDay) {
    if (!isTime(b.startTime)) return '시작 시간이 올바르지 않아요';
    startTime = b.startTime;
    endTime = isTime(b.endTime) ? b.endTime : null;
  }
  const location = typeof b.location === 'string' ? b.location.trim().slice(0, 500) : '';
  const description = typeof b.description === 'string' ? b.description.trim().slice(0, 4000) : '';
  return { title, date: b.date, endDate, allDay, startTime, endTime, location, description };
}

/** 구글 API 에 보낼 일정 본문 */
export function toGoogleEvent(input: EventInput): Record<string, unknown> {
  const base = { summary: input.title, location: input.location, description: input.description };
  if (input.allDay) {
    return { ...base, start: { date: input.date }, end: { date: addDays(input.endDate, 1) } };
  }
  const start = input.startTime!;
  let endDate = input.endDate;
  let end = input.endTime;
  if (!end) {
    // 끝 시간을 안 적으면 1시간짜리
    const [h, m] = start.split(':').map(Number);
    const total = h * 60 + m + 60;
    if (total >= 24 * 60) endDate = addDays(endDate, 1);
    end = `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }
  // 같은 날인데 끝 시간이 시작보다 이르거나 같으면 다음 날 끝나는 일정 (예: 22:00–00:00)
  if (endDate === input.date && end <= start) endDate = addDays(endDate, 1);
  return {
    ...base,
    start: { dateTime: `${input.date}T${start}:00`, timeZone: GOOGLE_TZ },
    end: { dateTime: `${endDate}T${end}:00`, timeZone: GOOGLE_TZ },
  };
}

// ============================================
// 기간의 일정 읽기 (일정 API·AI 가 함께 씀)
// ============================================
const LIST_MAX_CALENDARS = 20;
const LIST_MAX_PAGES = 4;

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

export type CalendarListResult =
  | { status: 'not_configured' | 'not_connected' | 'list_failed'; events: CalendarEvent[]; partial: false }
  | { status: 'ok'; events: CalendarEvent[]; partial: boolean };

/** 구글 캘린더에서 보이게 해 둔 캘린더 모두(+ 기본 캘린더)의 일정. from·to 는 한국 날짜(끝 날짜 포함) */
export async function listCalendarEvents(supabase: SupabaseClient, userId: string, from: string, to: string): Promise<CalendarListResult> {
  if (!googleConfig()) return { status: 'not_configured', events: [], partial: false };
  const token = await getGoogleAccessToken(supabase, userId);
  if (!token) return { status: 'not_connected', events: [], partial: false };

  const listRes = await googleFetch(token, '/users/me/calendarList?maxResults=250');
  if (!listRes.ok) return { status: 'list_failed', events: [], partial: false };
  const list = ((await listRes.json()) as { items?: CalendarListEntry[] }).items ?? [];
  const calendars = list.filter((c) => !c.deleted && (c.primary || c.selected)).slice(0, LIST_MAX_CALENDARS);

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
      for (let page = 0; page < LIST_MAX_PAGES; page++) {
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
  return { status: 'ok', events, partial: failed > 0 };
}
