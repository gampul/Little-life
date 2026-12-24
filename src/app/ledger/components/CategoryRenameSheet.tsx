'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight, IconPencil } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { getSupabase } from '../../../lib/supabase';
import { invalidateFinance } from '../../../lib/financeQueries';
import { categoryIcon } from '../ledgerUtils';

type TxKind = '수입' | '지출';

interface CountRow {
  transaction_type: string;
  category: string;
  sub_category: string | null;
  tx_count: number;
}

interface CategoryItem {
  name: string;
  count: number;
  subs: { name: string; count: number }[];
}

/** 일반 입력용이 아닌 분류 — 이름을 바꾸면 이체·잔액수정 처리가 어긋남 */
const RESERVED = ['자산이체', '잔액수정'];

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** 처음 열 때 보여 줄 쪽 */
  initialType?: TxKind;
}

/**
 * 수입·지출 분류 관리 — 분류와 세부 분류의 이름을 고친다.
 * 분류 목록은 거래에서 쓰인 이름으로 만들어지므로, 이름을 고치면 그 분류의 지난 거래 전체가 바뀐다.
 * 이미 있는 이름으로 바꾸면 두 분류가 합쳐진다 (확인 후).
 */
export function CategoryRenameSheet({ isOpen, onClose, initialType = '지출' }: Props) {
  const supabase = getSupabase();
  const queryClient = useQueryClient();
  const [type, setType] = useState<TxKind>(initialType);
  const [rows, setRows] = useState<CountRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [openCat, setOpenCat] = useState<string | null>(null);
  /** 고치는 중인 항목 — sub 가 없으면 분류, 있으면 세부 분류 */
  const [editing, setEditing] = useState<{ category: string; sub: string | null } | null>(null);
  const [text, setText] = useState('');

  const load = useCallback(async () => {
    if (!supabase) return;
    const { data, error: e } = await supabase.rpc('get_transaction_category_counts');
    if (e) { setError('분류를 불러오지 못했어요. 잠시 후 다시 열어 주세요.'); setRows([]); return; }
    setRows(((data ?? []) as CountRow[]).map((r) => ({ ...r, tx_count: Number(r.tx_count) || 0 })));
  }, [supabase]);

  useEffect(() => {
    if (!isOpen) return;
    setType(initialType);
    setError(null);
    setNotice(null);
    setEditing(null);
    setOpenCat(null);
    load();
  }, [isOpen, initialType, load]);

  const items = useMemo<CategoryItem[]>(() => {
    const map = new Map<string, CategoryItem>();
    for (const r of rows ?? []) {
      if (r.transaction_type !== type || RESERVED.includes(r.category.trim())) continue;
      const cur = map.get(r.category) ?? { name: r.category, count: 0, subs: [] };
      cur.count += r.tx_count;
      if (r.sub_category) cur.subs.push({ name: r.sub_category, count: r.tx_count });
      map.set(r.category, cur);
    }
    const list = [...map.values()];
    list.forEach((c) => c.subs.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko')));
    return list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko'));
  }, [rows, type]);

  const startEdit = (category: string, sub: string | null) => {
    setEditing({ category, sub });
    setText(sub ?? category);
    setError(null);
    setNotice(null);
  };

  const save = async () => {
    if (!supabase || !editing || saving) return;
    const next = text.trim();
    const cur = editing.sub ?? editing.category;
    if (!next) { setError('이름을 적어 주세요.'); return; }
    if (next === cur) { setEditing(null); return; }
    if (!editing.sub && RESERVED.includes(next)) { setError(`'${next}' 은 쓸 수 없는 이름이에요.`); return; }

    // 이미 있는 이름이면 합치기 — 되돌릴 수 없으므로 먼저 확인
    const cat = items.find((c) => c.name === editing.category);
    const clash = editing.sub ? cat?.subs.some((s) => s.name === next) : items.some((c) => c.name === next);
    if (clash) {
      const what = editing.sub ? '세부 분류' : '분류';
      if (!confirm(`'${next}' ${what}가 이미 있어요.\n'${cur}' 의 거래를 '${next}' 로 합칠까요? 합친 뒤에는 다시 나눌 수 없어요.`)) return;
    }

    setSaving(true);
    setError(null);
    const { data, error: e } = await supabase.rpc('rename_transaction_category', {
      p_type: type,
      p_old: editing.category,
      p_new: editing.sub ? editing.category : next,
      p_old_sub: editing.sub,
      p_new_sub: editing.sub ? next : null,
    });
    setSaving(false);
    if (e) { setError('이름을 바꾸지 못했어요. 다시 시도해 주세요.'); return; }
    setNotice(`'${cur}' → '${next}' · 거래 ${Number(data) || 0}건에 반영했어요.`);
    if (!editing.sub && openCat === editing.category) setOpenCat(next);
    setEditing(null);
    await load();
    invalidateFinance(queryClient);
  };

  if (!isOpen) return null;

  const editRow = (
    <div className="flex flex-1 items-center gap-1.5">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) save();
          if (e.key === 'Escape') setEditing(null);
        }}
        maxLength={40}
        autoFocus
        aria-label="새 이름"
        className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
      />
      <button type="button" onClick={save} disabled={saving} className="h-9 shrink-0 rounded-lg bg-gray-900 px-3 text-[13px] font-semibold text-white disabled:opacity-40 dark:bg-gray-100 dark:text-gray-900">
        {saving ? '저장 중…' : '저장'}
      </button>
      <button type="button" onClick={() => setEditing(null)} disabled={saving} className="h-9 shrink-0 rounded-lg px-2 text-[13px] text-gray-500 dark:text-gray-400">
        취소
      </button>
    </div>
  );
  const pencilBtn = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-600';

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="수입·지출 분류 관리"
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white dark:bg-gray-800"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3 dark:border-gray-700">
          <h2 className="text-lg font-bold text-gray-900 dark:text-white">수입·지출 분류</h2>
          <button onClick={onClose} aria-label="닫기" className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">✕</button>
        </div>

        <div className="grid grid-cols-2 border-b border-gray-200 dark:border-gray-700" role="tablist">
          {(['지출', '수입'] as TxKind[]).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={type === k}
              onClick={() => { setType(k); setEditing(null); setOpenCat(null); }}
              className={`py-2.5 text-sm font-medium ${type === k ? 'border-b-2 border-gray-900 text-gray-900 dark:border-white dark:text-white' : 'text-gray-500 dark:text-gray-400'}`}
            >
              {k}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          <p className="mb-2 text-[11.5px] text-gray-400">
            연필을 눌러 이름을 고치면 그 분류의 지난 거래 전체에 반영돼요. 분류를 누르면 세부 분류가 펼쳐져요.
          </p>
          {error && <div role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-900/30 dark:text-red-300">{error}</div>}
          {notice && <div role="status" className="mb-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-700 dark:bg-blue-900/30 dark:text-blue-200">{notice}</div>}

          {rows === null ? (
            <div className="py-8 text-center text-gray-500">불러오는 중…</div>
          ) : items.length === 0 ? (
            <p className="py-6 text-center text-sm text-gray-500 dark:text-gray-400">{type} 분류가 아직 없어요</p>
          ) : (
            <ul className="space-y-1.5">
              {items.map((c) => {
                const open = openCat === c.name;
                const editingThis = editing?.category === c.name && editing.sub === null;
                return (
                  <li key={c.name} className="rounded-lg bg-gray-50 dark:bg-gray-700">
                    <div className="flex items-center gap-1 py-1 pl-1 pr-1">
                      {editingThis ? (
                        <div className="flex flex-1 py-0.5 pl-1">{editRow}</div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setOpenCat(open ? null : c.name)}
                            aria-expanded={open}
                            className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1 text-left"
                          >
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center text-gray-400">
                              {c.subs.length > 0 ? (open ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />) : null}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-sm text-gray-900 dark:text-white">
                              <span className="mr-1">{categoryIcon(c.name)}</span>
                              {c.name}
                            </span>
                            <span className="shrink-0 text-xs tabular-nums text-gray-500 dark:text-gray-400">{c.count.toLocaleString('ko-KR')}건</span>
                          </button>
                          <button type="button" onClick={() => startEdit(c.name, null)} aria-label={`${c.name} 이름 수정`} className={pencilBtn}>
                            <IconPencil size={17} stroke={1.8} />
                          </button>
                        </>
                      )}
                    </div>
                    {open && c.subs.length > 0 && (
                      <ul className="border-t border-gray-200 py-1 pl-8 pr-1 dark:border-gray-600">
                        {c.subs.map((s) => (
                          <li key={s.name} className="flex items-center gap-1 py-0.5">
                            {editing?.category === c.name && editing.sub === s.name ? (
                              editRow
                            ) : (
                              <>
                                <span className="min-w-0 flex-1 truncate text-[13px] text-gray-700 dark:text-gray-200">{s.name}</span>
                                <span className="shrink-0 text-xs tabular-nums text-gray-500 dark:text-gray-400">{s.count.toLocaleString('ko-KR')}건</span>
                                <button type="button" onClick={() => startEdit(c.name, s.name)} aria-label={`${c.name} › ${s.name} 이름 수정`} className={pencilBtn}>
                                  <IconPencil size={16} stroke={1.8} />
                                </button>
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="border-t border-gray-200 px-4 py-3 dark:border-gray-700">
          <button onClick={onClose} className="w-full rounded-lg bg-gray-100 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600">
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
