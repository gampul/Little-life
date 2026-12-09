'use client';

import { useEffect, useState } from 'react';
import { getSupabase } from '../../lib/supabase';
import { useAuth } from '../components/AuthProvider';

/**
 * N년 전 오늘 — 글쓰기 화면 본문 아래에, 작성일자와 같은 월·일에 쓴 지난 해의 글을 보여 준다.
 * 1년 전은 글이 없어도 항상 표시하고, 그 뒤로는 가장 오래된 글이 있는 해까지 한 해씩 내려간다.
 */

interface PastMemo {
  id: string;
  title: string | null;
  content: string | null;
  excerpt: string | null;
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
          .select('id, title, content, excerpt, created_at')
          .eq('user_id', user.id)
          .in('id', matchIds)
          .order('created_at', { ascending: false });
        if (error) throw error;
        memos = (data ?? []) as PastMemo[];
      }

      const out: YearGroup[] = [];
      for (let year = y - 1; year >= oldestYear; year--) {
        out.push({
          yearsAgo: y - year,
          year,
          memos: memos.filter((memo) => new Date(memo.created_at).getFullYear() === year),
        });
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
    <section
      aria-label="N년 전 오늘 쓴 글"
      className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm mb-4 px-5 py-4"
    >
      <h3 className="text-xs font-medium text-gray-500 dark:text-gray-400">
        지난 해의 오늘 <span className="text-gray-400 dark:text-gray-500">· {m}월 {d}일</span>
      </h3>

      {failed ? (
        <p className="mt-3 text-sm text-gray-400 dark:text-gray-500">지난 글을 불러오지 못했어요.</p>
      ) : groups === null ? (
        <p className="mt-3 text-sm text-gray-400 dark:text-gray-500">불러오는 중…</p>
      ) : (
        <div className="mt-1 divide-y divide-gray-100 dark:divide-gray-800">
          {groups.map((g) => (
            <div key={g.year} className="py-3 last:pb-0">
              <p className="text-sm font-semibold text-gray-900 dark:text-white">
                {g.yearsAgo}년 전 오늘
                <span className="ml-1.5 text-xs font-normal text-gray-400 dark:text-gray-500">
                  {g.year}년 {m}월 {d}일
                </span>
              </p>
              {g.memos.length === 0 ? (
                <p className="mt-1.5 text-sm text-gray-400 dark:text-gray-500">이날 쓴 글이 없어요.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {g.memos.map((memo) => {
                    const text = previewText(memo);
                    return (
                      <li key={memo.id} className="rounded-xl bg-gray-50 dark:bg-gray-800/60 px-3.5 py-3">
                        <p className="text-[0.9375rem] font-semibold leading-snug text-gray-900 dark:text-white break-words">
                          {memo.title?.trim() || '제목 없음'}
                        </p>
                        {text && (
                          <p className="mt-1.5 text-sm leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-line break-words line-clamp-5">
                            {text}
                          </p>
                        )}
                        <a
                          href={`/memo/${memo.id}`}
                          target="_blank"
                          rel="noopener"
                          className="mt-2 inline-flex min-h-9 items-center text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
                          style={{ touchAction: 'manipulation' }}
                        >
                          글 보러 가기 →
                        </a>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
