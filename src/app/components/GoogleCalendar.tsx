'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { IconBrandGoogle, IconExternalLink, IconPlus, IconX } from '@tabler/icons-react';
import type { CalendarEvent } from '../../lib/googleCalendarServer';

/**
 * 구글 캘린더 연동 — 루틴 달력(이달의 그림)에 일정을 겹쳐 보여 주고, 날짜를 골라 추가·수정·삭제한다.
 * 구글 호출은 모두 /api/google/* 서버 라우트가 한다 (토큰은 브라우저로 오지 않음).
 */

export type GoogleStatus = 'loading' | 'not_configured' | 'disconnected' | 'connected';

const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const NOTICES: Record<string, string> = {
  connected: '구글 캘린더를 연결했어요.',
  denied: '구글 캘린더 연결을 취소했어요.',
  error: '구글 캘린더를 연결하지 못했어요. 다시 시도해 주세요.',
  login: '로그인한 뒤 다시 연결해 주세요.',
  not_configured: '구글 캘린더 연동 설정(클라이언트 ID·보안 비밀)이 아직 서버에 없어요.',
};

/** 한 달 치 구글 일정 */
export function useGoogleCalendar(month: string) {
  const [status, setStatus] = useState<GoogleStatus>('loading');
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [partial, setPartial] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // 구글 동의 화면에서 돌아왔을 때의 결과 (?gcal=...)
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('gcal');
    if (!result) return;
    setNotice(NOTICES[result] ?? null);
    url.searchParams.delete('gcal');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, []);

  useEffect(() => {
    let alive = true;
    const [y, m] = month.split('-').map(Number);
    const from = `${month}-01`;
    const to = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
    fetch(`/api/google/events?from=${from}&to=${to}`, { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!alive) return;
        if (res.status === 401) {
          setStatus('disconnected');
          setEvents([]);
          return;
        }
        if (body.configured === false) setStatus('not_configured');
        else setStatus(body.connected ? 'connected' : 'disconnected');
        setEvents(Array.isArray(body.events) ? body.events : []);
        setPartial(!!body.partial || (!res.ok && !!body.connected));
      })
      .catch(() => {
        if (alive) setPartial(true);
      });
    return () => {
      alive = false;
    };
  }, [month, tick]);

  // 날짜 → 그날 걸친 일정 (여러 날 일정은 날마다)
  const byDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      for (let d = ev.startDate, n = 0; d <= ev.endDate && n < 62; d = addDays(d, 1), n++) {
        if (d.slice(0, 7) !== month) continue;
        if (!map.has(d)) map.set(d, []);
        map.get(d)!.push(ev);
      }
    }
    return map;
  }, [events, month]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const disconnect = useCallback(async () => {
    const res = await fetch('/api/google/disconnect', { method: 'POST' });
    if (res.ok) {
      setStatus('disconnected');
      setEvents([]);
      setNotice('구글 캘린더 연결을 끊었어요.');
    } else {
      setNotice('연결을 끊지 못했어요. 다시 시도해 주세요.');
    }
  }, []);

  return { status, byDate, partial, notice, clearNotice: () => setNotice(null), reload, disconnect };
}

/** 달력 아래 한 줄 — 연결 버튼 / 안내 */
export function GoogleConnectLine({
  status,
  notice,
  partial,
  onClearNotice,
  onDisconnect,
}: {
  status: GoogleStatus;
  notice: string | null;
  partial: boolean;
  onClearNotice: () => void;
  onDisconnect: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (status === 'loading' && !notice) return null;
  return (
    <div className="mt-2 space-y-1">
      {notice && (
        <p role="status" className="flex items-start justify-between gap-2 rounded-lg bg-gray-100 dark:bg-gray-800 px-2.5 py-1.5 text-[12px] text-gray-700 dark:text-gray-200">
          <span>{notice}</span>
          <button type="button" onClick={onClearNotice} aria-label="닫기" className="shrink-0 text-gray-400 hover:text-gray-600">
            <IconX size={14} />
          </button>
        </p>
      )}
      {partial && status === 'connected' && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400">구글 일정 일부를 불러오지 못했어요.</p>
      )}
      <div className="flex items-center justify-end gap-2 text-[11px] text-gray-500 dark:text-gray-400">
        {status === 'connected' ? (
          confirming ? (
            <>
              <span>구글 캘린더 연결을 끊을까요?</span>
              <button type="button" onClick={() => { setConfirming(false); onDisconnect(); }} className="font-medium text-red-600 dark:text-red-400 hover:underline">
                끊기
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="hover:underline">
                취소
              </button>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1">
                <IconBrandGoogle size={12} stroke={2} />
                구글 캘린더 연결됨
              </span>
              <button type="button" onClick={() => setConfirming(true)} className="hover:underline">
                연결 끊기
              </button>
            </>
          )
        ) : status === 'loading' ? null : (
          <a
            href="/api/google/connect"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-medium text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-700"
          >
            <IconBrandGoogle size={12} stroke={2} />
            구글 캘린더 연결
          </a>
        )}
      </div>
    </div>
  );
}

const timeLabel = (ev: CalendarEvent, date: string): string => {
  if (ev.allDay) return ev.startDate === ev.endDate ? '종일' : `종일 · ${Number(ev.endDate.slice(5, 7))}/${Number(ev.endDate.slice(8))}까지`;
  if (ev.startDate === ev.endDate) return `${ev.startTime}${ev.endTime && ev.endTime !== ev.startTime ? `–${ev.endTime}` : ''}`;
  if (date === ev.startDate) return `${ev.startTime}부터`;
  if (date === ev.endDate) return `${ev.endTime}까지`;
  return '하루 종일';
};

/** 고른 날의 일정 목록 + 추가 */
export function GoogleDayEvents({ date, events, onChanged }: { date: string; events: CalendarEvent[]; onChanged: () => void }) {
  const [form, setForm] = useState<{ event: CalendarEvent | null } | null>(null);
  return (
    <div className="mt-3" aria-label="그날 구글 캘린더 일정">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">일정 {events.length > 0 && events.length}</span>
        <button
          type="button"
          onClick={() => setForm({ event: null })}
          className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-1 text-[12px] font-medium text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-700"
        >
          <IconPlus size={14} stroke={2} />
          일정 추가
        </button>
      </div>
      {events.length === 0 ? (
        <p className="mt-1 text-[12px] text-gray-400 dark:text-gray-500">이날 일정이 없어요.</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {events.map((ev) => (
            <li key={`${ev.calendarId}|${ev.id}`}>
              <button
                type="button"
                onClick={() => setForm({ event: ev })}
                className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: ev.color ?? '#4285f4' }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-gray-900 dark:text-white">{ev.title}</span>
                  <span className="block truncate text-[11px] text-gray-500 dark:text-gray-400">
                    {timeLabel(ev, date)}
                    {ev.location && ` · ${ev.location}`}
                    {` · ${ev.calendarName}`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {form && (
        <EventSheet
          date={date}
          event={form.event}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

const inputCls =
  'w-full rounded-xl bg-gray-50 dark:bg-gray-800 border border-transparent px-3 py-2.5 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 outline-none focus:bg-white dark:focus:bg-gray-900 focus:border-blue-400 dark:focus:border-blue-600 transition';

function EventSheet({ date, event, onClose, onSaved }: { date: string; event: CalendarEvent | null; onClose: () => void; onSaved: () => void }) {
  const readOnly = !!event && !event.canEdit;
  const [title, setTitle] = useState(event?.title === '(제목 없음)' ? '' : event?.title ?? '');
  const [allDay, setAllDay] = useState(event ? event.allDay : true);
  const [start, setStart] = useState(event?.startDate ?? date);
  const [end, setEnd] = useState(event?.endDate ?? date);
  const [startTime, setStartTime] = useState(event?.startTime ?? '09:00');
  const [endTime, setEndTime] = useState(event?.endTime ?? '10:00');
  const [location, setLocation] = useState(event?.location ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = async () => {
    if (!title.trim()) {
      setError('제목을 입력해 주세요');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/google/events', {
        method: event ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          calendarId: event?.calendarId,
          eventId: event?.id,
          title,
          date: start,
          endDate: end < start ? start : end,
          allDay,
          startTime: allDay ? null : startTime,
          endTime: allDay ? null : endTime,
          location,
          description,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? '저장하지 못했어요');
        return;
      }
      onSaved();
    } catch {
      setError('저장하지 못했어요. 연결 상태를 확인해 주세요.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!event) return;
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ calendarId: event.calendarId, eventId: event.id });
      const res = await fetch(`/api/google/events?${qs}`, { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? '지우지 못했어요');
        return;
      }
      onSaved();
    } catch {
      setError('지우지 못했어요. 연결 상태를 확인해 주세요.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center bg-black/50 px-0 sm:px-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={event ? '일정' : '일정 추가'}
        className="w-full sm:max-w-md max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white dark:bg-gray-900 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-semibold text-gray-900 dark:text-white">{!event ? '일정 추가' : readOnly ? '일정' : '일정 수정'}</h3>
          <button type="button" onClick={onClose} aria-label="닫기" className="p-1 text-gray-400 hover:text-gray-600">
            <IconX size={18} />
          </button>
        </div>

        {event && (
          <p className="mb-3 text-[12px] text-gray-500 dark:text-gray-400">
            {event.calendarName}
            {readOnly && ' · 보기만 할 수 있는 일정이에요'}
            {!readOnly && event.recurring && ' · 반복 일정이라 여기서 고치면 이 날짜 것만 바뀌어요'}
          </p>
        )}

        <fieldset disabled={readOnly || busy} className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">제목</span>
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} placeholder="팀 점심" className={inputCls} />
          </label>

          <label className="flex items-center justify-between">
            <span className="text-sm text-gray-700 dark:text-gray-200">종일</span>
            <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} className="h-5 w-5 accent-[#1E3A5F]" />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">시작 날짜</span>
              <input
                type="date"
                value={start}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) return;
                  setStart(v);
                  if (end < v) setEnd(v);
                }}
                className={inputCls}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">끝 날짜</span>
              <input type="date" value={end} min={start} onChange={(e) => e.target.value && setEnd(e.target.value)} className={inputCls} />
            </label>
          </div>

          {!allDay && (
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">시작 시간</span>
                <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className={inputCls} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">끝 시간</span>
                <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className={inputCls} />
              </label>
            </div>
          )}

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">장소</span>
            <input type="text" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={500} className={inputCls} />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">메모</span>
            <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} className={`${inputCls} resize-none leading-relaxed`} />
          </label>
        </fieldset>

        {error && (
          <p role="alert" className="mt-3 text-[13px] text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        {event?.htmlLink && (
          <a
            href={event.htmlLink}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-1 text-[12px] text-blue-600 dark:text-blue-400 hover:underline"
          >
            <IconExternalLink size={13} />
            구글 캘린더에서 열기
          </a>
        )}

        {!readOnly && (
          <div className="mt-4 flex items-center gap-2">
            {event &&
              (confirmDelete ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={remove}
                    className="rounded-xl bg-red-600 px-3 py-2.5 text-sm font-medium text-white disabled:opacity-50"
                  >
                    구글 캘린더에서 삭제
                  </button>
                  <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)} className="px-2 py-2.5 text-sm text-gray-500">
                    취소
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                  className="rounded-xl px-3 py-2.5 text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                >
                  삭제
                </button>
              ))}
            {!confirmDelete && (
              <button
                type="button"
                disabled={busy}
                onClick={save}
                className="ml-auto rounded-xl bg-[#1E3A5F] px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900"
              >
                {busy ? '저장 중…' : '저장'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
