'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconChevronDown, IconChevronUp, IconEye, IconEyeOff, IconTrash } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { getSupabase } from '../../../lib/supabase';
import { financeKeys } from '../../../lib/financeQueries';
import { HIDE_ZERO_KEY, makeAssetSorter, makeGroupResolver, type AssetCategory, type AssetMapping } from '../assetGroups';

interface Mapping extends AssetMapping {
  id: string;
}

interface CategoryManagerProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  assetNames: string[];
  /** 계좌 잔액 — 순서를 정하지 않은 계좌를 자산 화면과 같은 순서(금액 큰 순)로 보여 주는 데 씀 */
  balances?: { asset_name: string; balance: number }[];
  /** 0원 숨기기를 바꿨을 때 (자산 화면이 바로 반영) */
  onHideZeroChange?: (hide: boolean) => void;
  onUpdate: () => void;
}

/** 목록 한 줄 — 직접 만든 그룹(category 있음) 또는 이름으로 자동 분류된 그룹(category 없음) */
interface Row {
  key: string;
  name: string;
  icon: string;
  order: number;
  category: AssetCategory | null;
  count: number;
}

/**
 * 자산 설정 — 자산 화면에 보이는 그룹 전체(직접 만든 그룹 + 자동 그룹)를 한 목록에서 순서대로 관리하고,
 * 계좌마다 그룹·그룹 안 순서·숨김을 정한다.
 * 자산/부채를 따로 나누지 않는다: 상단 자산·부채 합계는 계좌 잔액의 부호로 정해지므로 그룹 종류와 무관.
 * 숨긴 계좌는 자산 화면 목록에서만 빠지고 합계에는 그대로 들어간다.
 */
export function CategoryManager({ isOpen, onClose, userId, assetNames, balances, onHideZeroChange, onUpdate }: CategoryManagerProps) {
  const supabase = getSupabase();
  const queryClient = useQueryClient();
  const [categories, setCategories] = useState<AssetCategory[]>([]);
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const loadedOnce = useRef(false);
  const [hideZero, setHideZero] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    try { setHideZero(localStorage.getItem(HIDE_ZERO_KEY) === '1'); } catch {}
  }, [isOpen]);

  const toggleHideZero = () => {
    const v = !hideZero;
    setHideZero(v);
    try { localStorage.setItem(HIDE_ZERO_KEY, v ? '1' : '0'); } catch {}
    onHideZeroChange?.(v);
  };

  const loadData = useCallback(async () => {
    if (!supabase) return;
    // 처음 열 때만 "불러오는 중" — 저장 뒤 다시 받을 때는 목록을 그대로 둠 (깜빡임·스크롤 초기화 방지)
    if (!loadedOnce.current) setIsLoading(true);
    const [catRes, mapRes] = await Promise.all([
      supabase.from('asset_categories').select('id, name, type, sort_order').eq('user_id', userId).order('sort_order', { ascending: true }),
      supabase.from('asset_category_mappings').select('id, asset_name, category_id, is_hidden, sort_order').eq('user_id', userId),
    ]);
    if (catRes.error || mapRes.error) {
      setError('그룹을 불러오지 못했어요. 잠시 후 다시 열어 주세요.');
    } else {
      setCategories((catRes.data ?? []) as AssetCategory[]);
      setMappings((mapRes.data ?? []) as Mapping[]);
    }
    loadedOnce.current = true;
    setIsLoading(false);
  }, [supabase, userId]);

  useEffect(() => {
    if (isOpen && userId) {
      setError(null);
      loadData();
    }
  }, [isOpen, userId, loadData]);

  const resolver = useMemo(() => makeGroupResolver(categories, mappings), [categories, mappings]);

  // 화면에 보이는 순서 그대로의 그룹 목록
  const rows = useMemo<Row[]>(() => {
    const map = new Map<string, Row>();
    for (const c of categories) {
      const g = resolver.fromCategory(c);
      map.set(g.key, { key: g.key, name: g.name, icon: g.icon, order: g.order, category: c, count: 0 });
    }
    for (const name of assetNames) {
      const g = resolver.groupOf(name);
      const row = map.get(g.key) ?? { key: g.key, name: g.name, icon: g.icon, order: g.order, category: null, count: 0 };
      row.count += 1;
      map.set(g.key, row);
    }
    return [...map.values()].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ko'));
  }, [categories, assetNames, resolver]);

  // 계좌 목록 — 그룹별로, 자산 화면에 보이는 순서 그대로 (숨긴 계좌도 제자리에)
  const accountGroups = useMemo(() => {
    const balanceByName = new Map((balances ?? []).map((b) => [b.asset_name, b.balance]));
    const sorter = makeAssetSorter(mappings);
    const byKey = new Map<string, { asset_name: string; balance: number }[]>();
    for (const name of assetNames) {
      const key = resolver.groupOf(name).key;
      const list = byKey.get(key) ?? [];
      list.push({ asset_name: name, balance: balanceByName.get(name) ?? 0 });
      byKey.set(key, list);
    }
    return rows
      .map((row) => ({ row, items: (byKey.get(row.key) ?? []).sort(sorter) }))
      .filter((g) => g.items.length > 0);
  }, [assetNames, balances, mappings, resolver, rows]);
  const hiddenTotal = useMemo(
    () => mappings.filter((m) => m.is_hidden && assetNames.includes(m.asset_name)).length,
    [mappings, assetNames]
  );

  const fail = (msg: string) => { setError(msg); loadData(); };
  // 자산 화면·통계가 쓰는 그룹 캐시도 새로 받게 함 (설정 화면에서 바꿨을 때 포함)
  const done = () => {
    loadData();
    queryClient.invalidateQueries({ queryKey: financeKeys.assets(userId) });
    onUpdate();
  };

  // 그룹 추가 — 맨 아래에
  const addCategory = async () => {
    const name = newCategoryName.trim();
    if (!supabase || !name || saving) return;
    if (rows.some((r) => r.name === name)) { setError(`'${name}' 그룹이 이미 있어요.`); return; }
    setSaving(true);
    setError(null);
    const maxOrder = categories.reduce((m, c) => Math.max(m, c.sort_order), -1);
    const { error: e } = await supabase
      .from('asset_categories')
      .insert({ user_id: userId, name, type: 'asset', sort_order: maxOrder + 1 });
    setSaving(false);
    if (e) return fail('그룹을 추가하지 못했어요.');
    setNewCategoryName('');
    done();
  };

  const deleteCategory = async (row: Row) => {
    if (!supabase || !row.category || saving) return;
    if (!confirm(`'${row.name}' 그룹을 삭제할까요? 안에 있던 계좌는 자동 분류로 돌아가요.`)) return;
    setSaving(true);
    setError(null);
    const { error: e } = await supabase.from('asset_categories').delete().eq('id', row.category.id);
    setSaving(false);
    if (e) return fail('그룹을 삭제하지 못했어요.');
    done();
  };

  const updateCategoryName = async (categoryId: string) => {
    const name = editName.trim();
    const cur = categories.find((c) => c.id === categoryId);
    setEditingCategory(null);
    setEditName('');
    if (!supabase || !name || !cur || cur.name === name) return;
    if (rows.some((r) => r.name === name)) { setError(`'${name}' 그룹이 이미 있어요.`); return; }
    setError(null);
    const { error: e } = await supabase.from('asset_categories').update({ name }).eq('id', categoryId);
    if (e) return fail('이름을 바꾸지 못했어요.');
    done();
  };

  // 순서 변경 — 보이는 목록 전체의 순서를 0,1,2… 로 한 번에 저장.
  // 자동 그룹은 같은 이름의 줄을 만들어 순서를 기억시킨다 (계좌 연결은 자동 분류 그대로).
  const moveRow = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (!supabase || saving || target < 0 || target >= rows.length) return;
    const next = [...rows];
    [next[index], next[target]] = [next[target], next[index]];

    const before = categories;
    // 먼저 화면에 반영 (자동 그룹은 임시 id 로)
    setCategories(next.map((r, i) => (
      r.category ? { ...r.category, sort_order: i } : { id: r.key, name: r.name, type: 'asset' as const, sort_order: i }
    )));
    setSaving(true);
    setError(null);
    const { error: e } = await supabase
      .from('asset_categories')
      .upsert(
        next.map((r, i) => ({ user_id: userId, name: r.name, type: r.category?.type ?? 'asset', sort_order: i })),
        { onConflict: 'user_id,name,type' }
      );
    setSaving(false);
    if (e) {
      setCategories(before);
      setError('순서를 저장하지 못했어요. 다시 시도해 주세요.');
      return;
    }
    done();
  };

  // 계좌의 그룹 지정 ('' = 자동 분류)
  const mapAssetToCategory = async (assetName: string, categoryId: string | null) => {
    if (!supabase) return;
    setError(null);
    const existing = mappings.find((m) => m.asset_name === assetName);
    if (!existing && !categoryId) return;
    // 숨김·순서를 정해 둔 계좌는 줄을 지우지 않고 그룹만 비움 (자동 분류로 돌아감)
    const keepRow = !!existing?.is_hidden || typeof existing?.sort_order === 'number';
    const res = categoryId === null && !keepRow
      ? await supabase.from('asset_category_mappings').delete().eq('user_id', userId).eq('asset_name', assetName)
      : await supabase
          .from('asset_category_mappings')
          .upsert({ user_id: userId, asset_name: assetName, category_id: categoryId }, { onConflict: 'user_id,asset_name' });
    if (res.error) return fail('계좌의 그룹을 바꾸지 못했어요.');
    done();
  };

  // 계좌 숨김 / 다시 보이기 — 먼저 화면에 반영하고 실패하면 되돌림
  const toggleHidden = async (assetName: string) => {
    if (!supabase || saving) return;
    const before = mappings;
    const existing = mappings.find((m) => m.asset_name === assetName);
    const next = !existing?.is_hidden;
    setMappings(existing
      ? mappings.map((m) => (m.asset_name === assetName ? { ...m, is_hidden: next } : m))
      : [...mappings, { id: `tmp-${assetName}`, asset_name: assetName, category_id: null, is_hidden: next, sort_order: null }]);
    setSaving(true);
    setError(null);
    const { error: e } = await supabase
      .from('asset_category_mappings')
      .upsert({ user_id: userId, asset_name: assetName, is_hidden: next }, { onConflict: 'user_id,asset_name' });
    setSaving(false);
    if (e) {
      setMappings(before);
      setError(next ? '계좌를 숨기지 못했어요. 다시 시도해 주세요.' : '계좌를 다시 보이게 하지 못했어요. 다시 시도해 주세요.');
      return;
    }
    done();
  };

  // 그룹 안 계좌 순서 변경 — 그 그룹의 계좌 전체 순서를 0,1,2… 로 한 번에 저장
  const moveAsset = async (groupKey: string, index: number, direction: -1 | 1) => {
    const group = accountGroups.find((g) => g.row.key === groupKey);
    const target = index + direction;
    if (!supabase || saving || !group || target < 0 || target >= group.items.length) return;
    const names = group.items.map((i) => i.asset_name);
    [names[index], names[target]] = [names[target], names[index]];
    const orderOf = new Map(names.map((n, i) => [n, i]));

    const before = mappings;
    const known = new Set(mappings.map((m) => m.asset_name));
    setMappings([
      ...mappings.map((m) => (orderOf.has(m.asset_name) ? { ...m, sort_order: orderOf.get(m.asset_name)! } : m)),
      ...names.filter((n) => !known.has(n)).map((n) => ({ id: `tmp-${n}`, asset_name: n, category_id: null, is_hidden: false, sort_order: orderOf.get(n)! })),
    ]);
    setSaving(true);
    setError(null);
    const { error: e } = await supabase
      .from('asset_category_mappings')
      .upsert(names.map((n, i) => ({ user_id: userId, asset_name: n, sort_order: i })), { onConflict: 'user_id,asset_name' });
    setSaving(false);
    if (e) {
      setMappings(before);
      setError('계좌 순서를 저장하지 못했어요. 다시 시도해 주세요.');
      return;
    }
    done();
  };

  if (!isOpen) return null;

  const moveBtn = 'flex h-9 w-9 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-200 disabled:opacity-25 disabled:hover:bg-transparent dark:text-gray-300 dark:hover:bg-gray-600';

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[200] p-4">
      <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-900 dark:text-white">자산 설정</h2>
          <button
            onClick={onClose}
            aria-label="닫기"
            className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {isLoading ? (
            <div className="text-center py-8 text-gray-500">불러오는 중…</div>
          ) : (
            <>
              {error && (
                <div role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-900/30 dark:text-red-300">
                  {error}
                </div>
              )}

              <div className="mb-5">
                <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">표시</h3>
                <button
                  type="button"
                  role="switch"
                  aria-checked={hideZero}
                  onClick={toggleHideZero}
                  className="mt-2 flex w-full items-center gap-3 rounded-lg bg-gray-50 px-3 py-2.5 text-left dark:bg-gray-700"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-gray-900 dark:text-white">0원인 계좌 숨기기</span>
                    <span className="block text-[11px] text-gray-400">잔액이 0원인 계좌를 자산 화면 목록에서 뺍니다. 이 기기에만 적용돼요.</span>
                  </span>
                  <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${hideZero ? 'bg-gray-900 dark:bg-gray-100' : 'bg-gray-300 dark:bg-gray-500'}`} aria-hidden="true">
                    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all dark:bg-gray-800 ${hideZero ? 'left-[22px]' : 'left-0.5'}`} />
                  </span>
                </button>
              </div>

              <h3 className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">그룹</h3>
              <div className="flex gap-2 mb-4">
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="새 그룹 이름 (예: 부채, 연금)"
                  className="flex-1 px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) addCategory(); }}
                />
                <button
                  onClick={addCategory}
                  disabled={saving || !newCategoryName.trim()}
                  className="px-4 py-2 text-sm font-medium text-white rounded-lg bg-gray-900 disabled:opacity-40 dark:bg-gray-100 dark:text-gray-900"
                >
                  추가
                </button>
              </div>

              <div className="mb-6">
                <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">그룹 순서</h3>
                <p className="mb-2 mt-0.5 text-[11px] text-gray-400">자산 화면에 이 순서대로 보여요. 화살표로 위아래로 옮기세요.</p>
                {rows.length === 0 ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-4">그룹이 없습니다</p>
                ) : (
                  <ul className="space-y-1.5">
                    {rows.map((row, index) => (
                      <li key={row.key} className="flex items-center gap-1 rounded-lg bg-gray-50 py-1 pl-1 pr-2 dark:bg-gray-700">
                        <button
                          type="button"
                          onClick={() => moveRow(index, -1)}
                          disabled={index === 0 || saving}
                          aria-label={`${row.name} 위로`}
                          className={moveBtn}
                        >
                          <IconChevronUp size={20} stroke={2} />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveRow(index, 1)}
                          disabled={index === rows.length - 1 || saving}
                          aria-label={`${row.name} 아래로`}
                          className={moveBtn}
                        >
                          <IconChevronDown size={20} stroke={2} />
                        </button>

                        {row.category && editingCategory === row.category.id ? (
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur(); }}
                            onBlur={() => updateCategoryName(row.category!.id)}
                            className="ml-1 min-w-0 flex-1 px-2 py-1 text-sm border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
                            autoFocus
                          />
                        ) : (
                          <span
                            className={`ml-1 min-w-0 flex-1 truncate text-sm text-gray-900 dark:text-white ${row.category && !row.icon ? 'cursor-pointer' : ''}`}
                            onClick={() => {
                              // 자동 그룹(이름으로 연결됨)은 이름을 바꾸면 연결이 끊기므로 직접 만든 그룹만
                              if (!row.category || row.icon) return;
                              setEditingCategory(row.category.id);
                              setEditName(row.category.name);
                            }}
                          >
                            {row.icon && <span className="mr-1">{row.icon}</span>}
                            {row.name}
                            {row.icon && <span className="ml-1.5 rounded bg-gray-200 px-1 py-0.5 text-[10px] text-gray-500 dark:bg-gray-600 dark:text-gray-300">자동</span>}
                          </span>
                        )}

                        <span className="shrink-0 text-xs tabular-nums text-gray-500 dark:text-gray-400">{row.count}개</span>

                        {row.category && (!row.icon || row.count === 0) ? (
                          <button
                            type="button"
                            onClick={() => deleteCategory(row)}
                            disabled={saving}
                            aria-label={`${row.name} 삭제`}
                            className="flex h-9 w-8 shrink-0 items-center justify-center text-red-500 hover:text-red-700 disabled:opacity-40"
                          >
                            <IconTrash size={17} stroke={1.8} />
                          </button>
                        ) : (
                          <span className="w-8 shrink-0" />
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">계좌 순서 · 숨기기 · 그룹</h3>
                <p className="mb-2 mt-0.5 text-[11px] text-gray-400">
                  화살표로 그룹 안 순서를 바꾸고, 눈 아이콘으로 자산 화면에서 숨겨요. 숨긴 계좌도 합계에는 들어가요.
                  {hiddenTotal > 0 && ` 지금 숨긴 계좌 ${hiddenTotal}개.`}
                </p>
                {accountGroups.map(({ row, items }) => (
                  <section key={row.key} className="mb-3" aria-label={`${row.name} 계좌`}>
                    <div className="px-1 pb-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                      {row.icon && <span className="mr-1">{row.icon}</span>}
                      {row.name}
                    </div>
                    <ul className="space-y-1.5">
                      {items.map((item, index) => {
                        const assetName = item.asset_name;
                        const mapping = mappings.find((m) => m.asset_name === assetName);
                        const current = mapping?.category_id && categories.some((c) => c.id === mapping.category_id) ? mapping.category_id : '';
                        const auto = resolver.autoOf(assetName);
                        const hidden = !!mapping?.is_hidden;
                        return (
                          <li key={assetName} className="flex items-center gap-1 rounded-lg bg-gray-50 py-1 pl-1 pr-1 dark:bg-gray-700">
                            <button
                              type="button"
                              onClick={() => moveAsset(row.key, index, -1)}
                              disabled={index === 0 || saving}
                              aria-label={`${assetName} 위로`}
                              className={moveBtn}
                            >
                              <IconChevronUp size={20} stroke={2} />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveAsset(row.key, index, 1)}
                              disabled={index === items.length - 1 || saving}
                              aria-label={`${assetName} 아래로`}
                              className={moveBtn}
                            >
                              <IconChevronDown size={20} stroke={2} />
                            </button>
                            <div className="ml-1 min-w-0 flex-1">
                              <div className={`truncate text-sm ${hidden ? 'text-gray-400 line-through dark:text-gray-500' : 'text-gray-900 dark:text-white'}`}>
                                {assetName}
                              </div>
                              <select
                                value={current}
                                onChange={(e) => mapAssetToCategory(assetName, e.target.value || null)}
                                aria-label={`${assetName} 그룹`}
                                className="mt-0.5 max-w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-[11px] text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
                              >
                                <option value="">자동 ({auto.name})</option>
                                {rows.filter((r) => r.category).map((r) => (
                                  <option key={r.key} value={r.category!.id}>{r.name}</option>
                                ))}
                              </select>
                            </div>
                            <button
                              type="button"
                              onClick={() => toggleHidden(assetName)}
                              disabled={saving}
                              aria-pressed={hidden}
                              aria-label={hidden ? `${assetName} 다시 보이기` : `${assetName} 숨기기`}
                              title={hidden ? '다시 보이기' : '숨기기'}
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg disabled:opacity-40 ${hidden ? 'text-gray-400 dark:text-gray-500' : 'text-gray-700 dark:text-gray-200'}`}
                            >
                              {hidden ? <IconEyeOff size={19} stroke={1.8} /> : <IconEye size={19} stroke={1.8} />}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700">
          <button
            onClick={onClose}
            className="w-full py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-600"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
