'use client';

import { useEffect, useState } from 'react';
import { getSupabase } from '../../lib/supabase';
import { useAuth } from '../components/AuthProvider';

/**
 * N년 전 오늘 — 글쓰기 화면 본문 아래에, 작성일자와 같은 월·일에 쓴 지난 해의 글을 보여 준다.
 * 1년 전은 글이 없어도 없다고 표시하고, 2년 전부터는 글이 있는 해만 보여 준다.
 */

interface PastMemo {
  id: string;
  title: string | null;
  content: string | null;
  excerpt: string | null;
  cover_image: string | null;
  created_at: string;
}

interface YearGroup {
  yearsAgo: number;
  year: number;
  memos: PastMemo[];
}

const BLOCK_END = /<\/(p|div|h[1-6]|li|blockquote|pre|tr)>|<br\s*\/?>/gi;

/** 글 본문(HTML)을 줄바꿈을 살린 텍스트로 — 빈 줄은 뺀다 */
function previewText(memo: PastMemo): string {
  const html = memo.content || '';
  if (!html) return (memo.excerpt || '').trim();
  const doc = new DOMParser().parseFromString(html.replace(BLOCK_END, '$&\n'), 'text/html');
  const text = doc.body.textContent || '';
  return text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 8)
    .join('\n');
}

export default function OnThisDay({ date, excludeId }: { date?: string; excludeId?: string | null }) {
  const { user } = useAuth();
  const [groups, setGroups] = useState<YearGroup[] | null>(null);
  const [failed, setFailed] = useState(false);

  const [y, m, d] = (date || '').split('-').map(Number);
  const valid = Boolean(y && m && d);

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase || !user || !valid) return;
    let alive = true;
    setGroups(null);
    setFailed(false);

    const load = async () => {
      // 1) 올해 이전 글의 날짜만 가볍게 받아 같은 월·일인 글을 찾는다
      const before = new Date(y, 0, 1).toISOString();
      const stamps: { id: string; created_at: string }[] = [];
      for (let off = 0; off < 20000; off += 1000) {
        const { data, error } = await supabase
          .from('memos')
          .select('id, created_at')
          .eq('user_id', user.id)
          .lt('created_at', before)
          .order('created_at', { ascending: false })
          .range(off, off + 999);
        if (error) throw error;
        stamps.push(...(data ?? []));
        if (!data || data.length < 1000) break;
      }

      let oldestYear = y - 1;
      const matchIds: string[] = [];
      for (const s of stamps) {
        const t = new Date(s.created_at);
        if (Number.isNaN(t.getTime())) continue;
        if (t.getFullYear() < oldestYear) oldestYear = t.getFullYear();
        if (t.getMonth() + 1 === m && t.getDate() === d && s.id !== excludeId) matchIds.push(s.id);
      }

      // 2) 해당하는 글만 내용까지 받는다
      let memos: PastMemo[] = [];
      if (matchIds.length > 0) {
        const { data, error } = await supabase
          .from('memos')
          .select('id, title, content, excerpt, cover_image, created_at')
          .eq('user_id', user.id)
          .in('id', matchIds)
          .order('created_at', { ascending: false });
        if (error) throw error;
        memos = (data ?? []) as PastMemo[];
      }

      const out: YearGroup[] = [];
      for (let year = y - 1; year >= oldestYear; year--) {
        const found = memos.filter((memo) => new Date(memo.created_at).getFullYear() === year);
        // 1년 전은 글이 없어도 없다고 알려 주고, 2년 전부터는 글이 있는 해만 보여 준다
        if (found.length === 0 && year !== y - 1) continue;
        out.push({ yearsAgo: y - year, year, memos: found });
      }
      if (alive) setGroups(out);
    };

    load().catch((err) => {
      console.error('N년 전 오늘 글 로드 실패:', err);
      if (alive) setFailed(true);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, date, excludeId]);

  if (!valid) return null;

  return (
    <section aria-label="N년 전 오늘 쓴 글" className="px-5 pb-5">
      <div className="h-px bg-gray-100 dark:bg-gray-800 mb-3" />
      {failed ? (
        <p className="text-xs text-gray-400 dark:text-gray-500">지난 해의 오늘 쓴 글을 불러오지 못했어요.</p>
      ) : groups === null ? (
        <p className="text-xs text-gray-400 dark:text-gray-500">지난 해의 오늘 쓴 글을 불러오는 중…</p>
      ) : (
        <div className="space-y-3">
          {groups.map((g) => (
            <div key={g.year}>
              <p className="text-xs font-medium text-gray-500 dark:text-gray-400">
                {g.yearsAgo}년 전 오늘
                <span className="ml-1.5 font-normal text-gray-400 dark:text-gray-500">
                  {g.year}년 {m}월 {d}일
                </span>
              </p>
              {g.memos.length === 0 ? (
                <p className="mt-1 text-sm text-gray-400 dark:text-gray-500">이날 쓴 글이 없어요.</p>
              ) : (
                g.memos.map((memo) => {
                  const text = previewText(memo);
                  return (
                    // 본문의 링크 북마크 카드와 같은 모양 (globals.css 의 .bookmark-card__*)
                    <a
                      key={memo.id}
                      href={`/memo/${memo.id}`}
                      target="_blank"
                      rel="noopener"
                      className="mt-2 flex items-stretch overflow-hidden rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-[#273244] hover:border-gray-300 dark:hover:border-gray-600 transition-colors"
                      style={{ touchAction: 'manipulation' }}
                    >
                      <span className="bookmark-card__body">
                        <span className="bookmark-card__title">{memo.title?.trim() || '제목 없음'}</span>
                        {text && (
                          <span className="bookmark-card__desc whitespace-pre-line break-words" style={{ WebkitLineClamp: 5 }}>
                            {text}
                          </span>
                        )}
                        <span className="bookmark-card__url">
                          {g.year}년 {m}월 {d}일 · 글 보러 가기
                        </span>
                      </span>
                      {memo.cover_image && (
                        <span className="bookmark-card__thumb">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={memo.cover_image}
                            alt=""
                            loading="lazy"
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        </span>
                      )}
                    </a>
                  );
                })
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
