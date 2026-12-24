'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { IconCheck, IconChevronDown, IconSearch, IconX } from '@tabler/icons-react';
import { getSupabase } from '../../../lib/supabase';
import { useAuth } from '../../components/AuthProvider';
import { hiddenAssetNames, makeAssetSorter, makeGroupResolver, type AssetCategory, type AssetMapping } from '../../assets/assetGroups';
import { categoryIcon } from '../ledgerUtils';

/** 최근 1년 사용 기록 — 자산·분류를 자주 쓴 순서로 보여 주기 위함 */
interface UsageRow {
  asset: string | null;
  transfer_asset: string | null;
  category: string | null;
  sub_category: string | null;
  transaction_type: string;
}

type PickerKind = 'asset' | 'transfer' | 'category' | 'sms';

interface TransactionFormProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (data: TransactionData) => Promise<void>;
  /** 수정할 거래 (없으면 새로 추가) */
  editing?: EditableTransaction | null;
  /** 수정 모드에서 삭제 */
  onDelete?: (id: string) => Promise<void>;
  /** 새로 추가할 때 기본 날짜 (YYYY-MM-DD, KST) */
  defaultDate?: string;
  /** 새로 추가할 때 미리 골라 둘 자산 (자산 화면에서 계좌를 펼쳐 등록할 때) */
  defaultAsset?: string;
}

export interface EditableTransaction {
  id: string;
  date: string;
  amount: number;
  transaction_type: '수입' | '지출' | '자산이체';
  is_transfer: boolean;
  asset: string;
  transfer_asset?: string | null;
  category: string;
  sub_category?: string | null;
  memo?: string | null;
}

/** KST 기준 YYYY-MM-DD */
export function kstDateString(d: Date = new Date()): string {
  return new Date(d.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export interface TransactionData {
  date: string;
  amount: number;
  transaction_type: '수입' | '지출' | '자산이체';
  is_transfer: boolean;
  asset: string;
  transfer_asset?: string;
  category: string;
  sub_category?: string;
  memo?: string;
}

interface Category {
  id: string;
  type: string;
  category: string;
  subcategory: string | null;
  is_system: boolean;
  sort_order: number;
  is_active: boolean;
}


interface AssetItem {
  asset_name: string;
  balance: number;
  is_debt: boolean;
}

export function TransactionForm({ isOpen, onClose, onSubmit, editing = null, onDelete, defaultDate, defaultAsset }: TransactionFormProps) {
  const { user: authUser } = useAuth();
  const [formData, setFormData] = useState<TransactionData>({
    date: kstDateString(),
    amount: 0,
    transaction_type: '지출',
    is_transfer: false,
    asset: '',
    category: '',
    sub_category: '',
    memo: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  // 카테고리 관련 상태
  const [categories, setCategories] = useState<Category[]>([]);
  const [isLoadingCategories, setIsLoadingCategories] = useState(true);
  
  // 자산 관련 상태
  const [assets, setAssets] = useState<AssetItem[]>([]);
  // 자산 화면의 그룹·순서·숨김 설정 — 자산 선택판을 자산 화면과 같은 모양으로 보여 주는 데 씀
  const [assetGroupData, setAssetGroupData] = useState<{ categories: AssetCategory[]; mappings: AssetMapping[] }>({ categories: [], mappings: [] });
  const [isLoadingAssets, setIsLoadingAssets] = useState(true);
  const [usage, setUsage] = useState<UsageRow[]>([]);
  const [picker, setPickerState] = useState<PickerKind | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const memoRef = useRef<HTMLTextAreaElement>(null);
  // 선택판은 시트 맨 위에 덮어 보이게 — 열 때 시트 스크롤을 맨 위로
  const setPicker = (k: PickerKind | null) => {
    if (k) sheetRef.current?.scrollTo({ top: 0 });
    setPickerState(k);
  };

  // 카테고리 및 자산 로드
  useEffect(() => {
    const loadData = async () => {
      setIsLoadingCategories(true);
      setIsLoadingAssets(true);
      try {
        const supabase = getSupabase();
        if (!supabase) {
          console.error('Supabase 클라이언트 초기화 실패');
          return;
        }
        const user = authUser;
        
        if (user) {
          // 카테고리 로드
          const { data: categoryData, error: categoryError } = await supabase.rpc('get_active_categories', {
            p_user_id: user.id,
            p_type: null
          });
          
          if (categoryError) {
            console.error('카테고리 로드 실패:', categoryError);
          } else {
            setCategories(categoryData || []);
            
            // 초기 카테고리 설정 (지출의 첫 번째 대분류)
            const expenseCategories = (categoryData || []).filter(
              (c: Category) => c.type === 'expense' && c.subcategory === null
            );
            if (expenseCategories.length > 0) {
              setFormData(prev => (prev.category ? prev : { ...prev, category: expenseCategories[0].category }));
            }
          }
          
          // 자산 목록 로드
          const { data: assetData, error: assetError } = await supabase.rpc('get_asset_balances', {
            p_user_id: user.id
          });
          
          // 자산 그룹·계좌 설정 (실패해도 선택판은 자동 분류로 보임)
          const [groupRes, mapRes] = await Promise.all([
            supabase.from('asset_categories').select('id, name, type, sort_order').eq('user_id', user.id).order('sort_order'),
            supabase.from('asset_category_mappings').select('asset_name, category_id, is_hidden, sort_order').eq('user_id', user.id),
          ]);
          setAssetGroupData({
            categories: (groupRes.data ?? []) as AssetCategory[],
            mappings: (mapRes.data ?? []) as AssetMapping[],
          });

          // 최근 1년 사용 기록 (자주 쓴 자산·분류 순서)
          const since = new Date(Date.now() - 365 * 86400000).toISOString();
          const rows: UsageRow[] = [];
          for (let off = 0; off < 5000; off += 1000) {
            const { data: page, error: uErr } = await supabase
              .from('transactions')
              .select('asset, transfer_asset, category, sub_category, transaction_type')
              .eq('user_id', user.id)
              .gte('date', since)
              .order('date', { ascending: false })
              .range(off, off + 999);
            if (uErr || !page) break;
            rows.push(...(page as UsageRow[]));
            if (page.length < 1000) break;
          }
          setUsage(rows);

          if (assetError) {
            console.error('자산 로드 실패:', assetError);
          } else {
            setAssets(assetData || []);
            
            // 초기 자산 설정 (첫 번째 자산)
            if (assetData && assetData.length > 0) {
              setFormData(prev => (prev.asset ? prev : { ...prev, asset: assetData[0].asset_name }));
            }
          }
        }
      } catch (err) {
        console.error('데이터 로드 실패:', err);
      } finally {
        setIsLoadingCategories(false);
        setIsLoadingAssets(false);
      }
    };
    
    if (isOpen) {
      // 열 때마다 수정 대상 / 새 거래로 초기화
      setError(null);
      if (editing) {
        setFormData({
          date: kstDateString(new Date(editing.date)),
          amount: Number(editing.amount) || 0,
          transaction_type: editing.transaction_type,
          is_transfer: editing.transaction_type === '자산이체',
          asset: editing.asset || '',
          transfer_asset: editing.transfer_asset || undefined,
          category: editing.category || '',
          sub_category: editing.sub_category || '',
          memo: editing.memo || '',
        });
      } else {
        setFormData({
          date: defaultDate || kstDateString(),
          amount: 0,
          transaction_type: '지출',
          is_transfer: false,
          asset: defaultAsset || '',
          category: '',
          sub_category: '',
          memo: '',
        });
      }
      loadData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, editing?.id]);

  // ── 한 화면 선택판용 목록 (자주 쓴 순서) ──
  const assetOptions = useMemo(() => {
    const cnt = new Map<string, number>();
    for (const u of usage) {
      for (const a of [u.asset, u.transfer_asset]) {
        const k = (a || '').trim();
        if (k) cnt.set(k, (cnt.get(k) ?? 0) + 1);
      }
    }
    const info = new Map(assets.map((a) => [a.asset_name.trim(), a]));
    const names = new Set<string>([...info.keys(), ...cnt.keys()]);
    // 자산 화면과 같은 그룹·그룹 순서·그룹 안 순서
    const { groupOf } = makeGroupResolver(assetGroupData.categories, assetGroupData.mappings);
    const hiddenNames = hiddenAssetNames(assetGroupData.mappings);
    const sorter = makeAssetSorter(assetGroupData.mappings);
    return [...names]
      .map((name) => {
        const g = groupOf(name);
        return {
          name,
          used: cnt.get(name) ?? 0,
          balance: Number(info.get(name)?.balance ?? 0),
          isDebt: !!info.get(name)?.is_debt,
          groupKey: g.key,
          groupName: g.name,
          groupIcon: g.icon,
          groupOrder: g.order,
          hidden: hiddenNames.has(name),
        };
      })
      .sort((a, b) =>
        a.groupOrder - b.groupOrder ||
        a.groupName.localeCompare(b.groupName, 'ko') ||
        sorter({ asset_name: a.name, balance: a.balance }, { asset_name: b.name, balance: b.balance }));
  }, [assets, usage, assetGroupData]);

  const categoryOptions = useMemo(() => {
    const dbType = formData.transaction_type === '수입' ? 'income' : 'expense';
    const mains = new Map<string, { used: number; subs: Map<string, number> }>();
    const touch = (main: string, sub: string | null, used: number) => {
      const m = main.trim();
      if (!m || m === '자산이체') return;
      const e = mains.get(m) ?? { used: 0, subs: new Map<string, number>() };
      e.used += used;
      const sk = (sub || '').trim();
      if (sk) e.subs.set(sk, (e.subs.get(sk) ?? 0) + used);
      mains.set(m, e);
    };
    for (const c of categories) if (c.type === dbType) touch(c.category, c.subcategory, 0);
    for (const u of usage) if (u.transaction_type === formData.transaction_type) touch(u.category || '', u.sub_category, 1);
    return [...mains.entries()]
      .map(([name, e]) => ({
        name,
        used: e.used,
        subs: [...e.subs.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n),
      }))
      // 잔액수정은 일반 입력용이 아니라 맨 뒤로
      .sort((a, b) => Number(a.name === '잔액수정') - Number(b.name === '잔액수정') || b.used - a.used || a.name.localeCompare(b.name, 'ko'));
  }, [categories, usage, formData.transaction_type]);

  // 새 거래: 자산·분류가 비어 있으면 가장 자주 쓴 것으로
  useEffect(() => {
    if (!isOpen || editing) return;
    setFormData((prev) => {
      let next = prev;
      // 기본 자산은 예전처럼 가장 자주 쓴 자산 (목록 순서는 자산 화면과 같아졌지만 기본값은 그대로)
      const mostUsed = assetOptions.reduce<(typeof assetOptions)[number] | null>((best, o) => (!best || o.used > best.used ? o : best), null);
      if (!prev.asset && mostUsed) next = { ...next, asset: mostUsed.name };
      if (prev.transaction_type !== '자산이체' && !prev.category && categoryOptions[0]) next = { ...next, category: categoryOptions[0].name };
      return next;
    });
  }, [isOpen, editing, assetOptions, categoryOptions]);

  /** 메모에 글을 넣는다 — 비어 있으면 그대로, 내용이 있으면 뒤에 이어 붙임. 줄바꿈은 공백으로(메모는 한 줄로 저장) */
  const addToMemo = (text: string) => {
    const clean = text.replace(/\s*\n+\s*/g, ' ').trim();
    if (!clean) return false;
    setFormData((prev) => ({ ...prev, memo: prev.memo?.trim() ? `${prev.memo.trim()} · ${clean}` : clean }));
    return true;
  };
  const [memoNotice, setMemoNotice] = useState('');
  const flashMemoNotice = (text: string) => {
    setMemoNotice(text);
    setTimeout(() => setMemoNotice((cur) => (cur === text ? '' : cur)), 4000);
  };
  /** 다른 앱에서 복사해 둔 문자를 메모에 붙여넣기 */
  const pasteClipboardToMemo = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!addToMemo(text)) flashMemoNotice('복사해 둔 글이 없어요. 문자 앱에서 내용을 길게 눌러 복사한 뒤 다시 눌러 주세요.');
    } catch {
      flashMemoNotice('붙여넣기 권한이 없어요. 메모 칸을 길게 눌러 붙여넣어 주세요.');
      memoRef.current?.focus();
    }
  };

  // 메모 칸 높이를 내용에 맞춤 (열 때, 내용이 바뀔 때, 선택판을 닫아 다시 보일 때)
  useEffect(() => {
    const el = memoRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [formData.memo, isOpen, picker]);

  const handleTypeChange = (type: '수입' | '지출' | '자산이체') => {
    const isTransfer = type === '자산이체';
    const typeMap: Record<string, string> = {
      '수입': 'income',
      '지출': 'expense',
      '자산이체': 'transfer'
    };
    const dbType = typeMap[type];
    
    // 해당 타입의 첫 번째 대분류 가져오기
    const mainCats = categories.filter(c => c.type === dbType && c.subcategory === null);
    const usedFirst = usage.find((u) => u.transaction_type === type && u.category && !['자산이체', '잔액수정'].includes(u.category.trim()))?.category?.trim();
    const firstCategory = usedFirst || (mainCats.length > 0 ? mainCats[0].category : '');
    
    setFormData({
      ...formData,
      transaction_type: type,
      is_transfer: isTransfer,
      category: isTransfer ? '자산이체' : firstCategory,
      sub_category: '',
      transfer_asset: isTransfer ? formData.transfer_asset : undefined,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (formData.amount <= 0) {
      setError('금액을 입력해주세요');
      return;
    }

    if (formData.transaction_type === '자산이체' && !formData.transfer_asset) {
      setError('이체 대상 자산을 선택해주세요');
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit(formData);
      // 폼 초기화
      setFormData({
        date: kstDateString(),
        amount: 0,
        transaction_type: '지출',
        is_transfer: false,
        asset: assets.length > 0 ? assets[0].asset_name : '',
        category: '',
        sub_category: '',
        memo: '',
      });
      onClose();
    } catch (err) {
      setError('저장 중 오류가 발생했습니다');
      console.error(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const [isDeleting, setIsDeleting] = useState(false);
  const handleDelete = async () => {
    if (!editing || !onDelete) return;
    if (!window.confirm('이 거래를 삭제할까요?')) return;
    setIsDeleting(true);
    try {
      await onDelete(editing.id);
      onClose();
    } catch (err) {
      setError('삭제 중 오류가 발생했습니다');
      console.error(err);
    } finally {
      setIsDeleting(false);
    }
  };

  if (!isOpen) return null;

  const isTransfer = formData.transaction_type === '자산이체';

  return (
    <div className="fixed inset-0 bg-black/50 z-[200] flex items-end justify-center" onClick={onClose}>
      <div ref={sheetRef} className={`relative w-full max-w-[412px] bg-white dark:bg-gray-800 rounded-t-2xl p-4 pb-6 max-h-[88vh] ${picker ? 'h-[88vh] overflow-hidden' : 'overflow-y-auto'}`} onClick={(e) => e.stopPropagation()}>
        {/* 헤더 */}
        <div className="flex items-center justify-between mb-4">
          <p className="text-lg font-bold text-gray-900 dark:text-white">
            {editing ? '거래 수정' : '거래 추가'}
          </p>
          <button
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-full bg-gray-100 dark:bg-gray-700 text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-600"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {/* 거래 유형 선택 */}
          <div className="mb-4">
            <div className="grid grid-cols-3 gap-2">
              {(['수입', '지출', '자산이체'] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => handleTypeChange(type)}
                  className={`py-2.5 rounded-xl text-sm font-medium transition-all ${
                    formData.transaction_type === type
                      ? type === '수입'
                        ? 'bg-blue-600 text-white shadow-md'
                        : type === '지출'
                        ? 'bg-red-600 text-white shadow-md'
                        : 'bg-gray-700 text-white shadow-md'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                  }`}
                >
                  {type}
                </button>
              ))}
            </div>
          </div>

          {/* 금액 · 날짜 — 한 줄 */}
          <div className="mb-3 grid grid-cols-2 gap-2">
            <div className="min-w-0">
              <label htmlFor="tx-amount" className="text-sm text-gray-700 dark:text-gray-300 mb-1 block">
                금액
              </label>
              <div className="relative">
                <input
                  id="tx-amount"
                  type="number"
                  inputMode="numeric"
                  value={formData.amount || ''}
                  onChange={(e) => setFormData({ ...formData, amount: parseInt(e.target.value) || 0 })}
                  placeholder="0"
                  className="w-full min-w-0 pl-3 pr-8 py-2.5 text-base text-right tabular-nums bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-base text-gray-500 dark:text-gray-400">원</span>
              </div>
            </div>
            <div className="min-w-0">
              <label htmlFor="tx-date" className="text-sm text-gray-700 dark:text-gray-300 mb-1 block">
                날짜
              </label>
              <input
                id="tx-date"
                type="date"
                value={formData.date}
                onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                className="w-full min-w-0 px-2 py-2.5 text-base bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          {/* 자산 · 분류 — 한 줄 (자산이체면 출금 자산 · 입금 자산) */}
          <div className="mb-3 grid grid-cols-2 gap-2">
            <div className="min-w-0">
              <label className="text-sm text-gray-700 dark:text-gray-300 mb-1 block">
                {isTransfer ? '출금 자산' : '자산'}
              </label>
              <PickerField
                loading={isLoadingAssets}
                value={formData.asset}
                placeholder="자산 선택"
                onClick={() => setPicker('asset')}
              />
            </div>
            {isTransfer ? (
              <div className="min-w-0">
                <label className="text-sm text-gray-700 dark:text-gray-300 mb-1 block">
                  입금 자산
                </label>
                <PickerField value={formData.transfer_asset || ''} placeholder="선택하세요" onClick={() => setPicker('transfer')} />
              </div>
            ) : (
              <div className="min-w-0">
                <label className="text-sm text-gray-700 dark:text-gray-300 mb-1 block">분류</label>
                <PickerField
                  loading={isLoadingCategories}
                  value={formData.category ? `${categoryIcon(formData.category)} ${formData.category}${formData.sub_category ? ` · ${formData.sub_category}` : ''}` : ''}
                  placeholder="분류 선택"
                  onClick={() => setPicker('category')}
                />
              </div>
            )}
          </div>

          {/* 메모 */}
          <div className="mb-4">
            <div className="mb-1 flex items-center gap-1.5">
              <label htmlFor="tx-memo" className="mr-auto text-sm text-gray-700 dark:text-gray-300">
                메모 (선택)
              </label>
              {/* 받은 문자(카드·배당 알림) 전체 내용을 메모에 넣기 */}
              <button
                type="button"
                onClick={() => setPicker('sms')}
                className="h-8 rounded-lg bg-gray-100 px-2.5 text-[12.5px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200"
              >
                받은 문자 넣기
              </button>
              <button
                type="button"
                onClick={pasteClipboardToMemo}
                className="h-8 rounded-lg bg-gray-100 px-2.5 text-[12.5px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200"
              >
                붙여넣기
              </button>
            </div>
            {/* 긴 메모도 잘리지 않게 내용에 맞춰 여러 줄로 늘어남. 줄바꿈은 넣지 않음(목록에서는 한 줄로 보이므로) */}
            <textarea
              id="tx-memo"
              ref={memoRef}
              rows={4}
              value={formData.memo || ''}
              onChange={(e) => setFormData({ ...formData, memo: e.target.value.replace(/\s*\n+\s*/g, ' ') })}
              onKeyDown={(e) => {
                // 엔터는 예전 한 줄 입력칸처럼 저장 (한글 조합 중에는 무시)
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder="메모를 입력하세요"
              className="block w-full min-h-[112px] resize-none overflow-hidden break-words px-3 py-2.5 text-base leading-snug bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {memoNotice && <p className="-mt-2 mb-3 text-[12px] text-gray-500 dark:text-gray-400">{memoNotice}</p>}

          {/* 에러 메시지 */}
          {error && (
            <p className="text-sm text-red-500 mb-3">{error}</p>
          )}

          {/* 버튼 */}
          <div className="flex gap-2">
            {editing && onDelete && (
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting || isSubmitting}
                className="px-4 py-3 text-base bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 font-medium rounded-xl disabled:opacity-50"
              >
                {isDeleting ? '삭제 중…' : '삭제'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 text-base bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-medium rounded-xl"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="flex-1 py-3 text-base bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-xl"
            >
              {isSubmitting ? '저장 중...' : '저장'}
            </button>
          </div>
        </form>

        {/* 자산·분류 선택판 — 한 화면에 모두 보이게 촘촘한 격자 */}
        {picker && (
          <div className="absolute inset-0 z-10 flex flex-col rounded-t-2xl bg-white dark:bg-gray-800">
            <div className="flex items-center justify-between px-4 pt-3 pb-2">
              <p className="text-[15px] font-bold text-gray-900 dark:text-white">
                {picker === 'sms' ? '받은 문자' : picker === 'asset' ? (isTransfer ? '출금 자산' : '자산') : picker === 'transfer' ? '입금 자산' : '분류'}
              </p>
              <button type="button" onClick={() => setPicker(null)} aria-label="닫기" className="flex h-8 w-8 items-center justify-center rounded-full bg-gray-100 text-gray-500 dark:bg-gray-700">
                <IconX size={16} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
              {picker === 'sms' ? (
                <ReceivedSmsList
                  userId={authUser?.id ?? null}
                  onPick={(text) => {
                    addToMemo(text);
                    setPicker(null);
                  }}
                />
              ) : picker !== 'category' ? (
                <AssetPickerList
                  key={picker}
                  options={assetOptions.filter((o) => picker !== 'transfer' || o.name !== formData.asset)}
                  current={(picker === 'transfer' ? formData.transfer_asset : formData.asset) || ''}
                  onPick={(name) => {
                    setFormData((prev) => (picker === 'transfer' ? { ...prev, transfer_asset: name } : { ...prev, asset: name }));
                    setPicker(null);
                  }}
                />
              ) : (
                <>
                  <div className="grid grid-cols-4 gap-1">
                    {categoryOptions.map((c) => {
                      const active = formData.category === c.name;
                      return (
                        <button
                          key={c.name}
                          type="button"
                          onClick={() => {
                            setFormData((prev) => ({ ...prev, category: c.name, sub_category: prev.category === c.name ? prev.sub_category : '' }));
                            if (c.subs.length === 0) setPicker(null);
                          }}
                          className={`flex min-h-[48px] flex-col items-center justify-center rounded-lg px-1 py-1 text-[11px] leading-tight ${
                            active ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900' : 'bg-gray-50 text-gray-800 dark:bg-gray-700/60 dark:text-gray-100'
                          }`}
                        >
                          <span className="text-[15px] leading-none">{categoryIcon(c.name)}</span>
                          <span className="mt-0.5 line-clamp-2 break-keep text-center">{c.name}</span>
                        </button>
                      );
                    })}
                  </div>
                  {(() => {
                    const cur = categoryOptions.find((c) => c.name === formData.category);
                    if (!cur || cur.subs.length === 0) return null;
                    return (
                      <div className="mt-3">
                        <p className="mb-1 text-[12px] text-gray-500 dark:text-gray-400">{cur.name} 세부 분류</p>
                        <div className="flex flex-wrap gap-1">
                          {['', ...cur.subs].map((sub) => {
                            const active = (formData.sub_category || '') === sub;
                            return (
                              <button
                                key={sub || '__none'}
                                type="button"
                                onClick={() => {
                                  setFormData((prev) => ({ ...prev, sub_category: sub }));
                                  setPicker(null);
                                }}
                                className={`rounded-full px-2.5 py-1 text-[12px] ${
                                  active ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'
                                }`}
                              >
                                {sub || '선택 안함'}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** 선택 칸 (누르면 선택판이 열림) */
function PickerField({ value, placeholder, onClick, loading }: { value: string; placeholder: string; onClick: () => void; loading?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="flex w-full items-center justify-between gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-left text-base outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700"
    >
      <span className={`min-w-0 truncate ${value ? 'text-gray-900 dark:text-white' : 'text-gray-400'}`}>{loading ? '로딩 중...' : value || placeholder}</span>
      <IconChevronDown size={16} className="shrink-0 text-gray-400" />
    </button>
  );
}

interface ReceivedSms {
  id: string;
  raw_sms: string | null;
  sender: string | null;
  amount: number | null;
  status: string | null;
  created_at: string;
}

/** 받은 문자 목록 — 카드·배당 알림으로 들어온 문자(확인 대기 목록에 쌓인 것) 중에서 골라 전체 내용을 메모에 넣는다 */
function ReceivedSmsList({ userId, onPick }: { userId: string | null; onPick: (text: string) => void }) {
  const [rows, setRows] = useState<ReceivedSms[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase || !userId) return;
    let alive = true;
    (async () => {
      const { data, error } = await supabase
        .from('pending_transactions')
        .select('id, raw_sms, sender, amount, status, created_at')
        .eq('user_id', userId)
        .not('raw_sms', 'is', null)
        .order('created_at', { ascending: false })
        .limit(30);
      if (!alive) return;
      if (error) setFailed(true);
      setRows(((data ?? []) as ReceivedSms[]).filter((r) => (r.raw_sms ?? '').trim()));
    })();
    return () => {
      alive = false;
    };
  }, [userId]);

  if (rows === null) return <p className="py-10 text-center text-sm text-gray-400">불러오는 중…</p>;
  if (failed) return <p className="py-10 text-center text-sm text-gray-400">받은 문자를 불러오지 못했어요.</p>;
  if (rows.length === 0) {
    return (
      <p className="py-10 text-center text-sm leading-relaxed text-gray-400">
        받은 문자가 없어요.
        <br />
        설정 &gt; 카드 알림 연동을 해 두면 카드·배당 문자가 여기에 모여요.
      </p>
    );
  }

  const when = (iso: string) => {
    const d = new Date(new Date(iso).getTime() + 9 * 3600000);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  };
  const STATUS: Record<string, string> = { pending: '확인 대기', confirmed: '등록함', dismissed: '지움' };

  return (
    <>
      <p className="px-1 pb-2 text-[12px] text-gray-500 dark:text-gray-400">누르면 문자 전체 내용이 메모에 들어가요. 최근 30건.</p>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onPick(r.raw_sms ?? '')}
              className="block w-full rounded-xl bg-gray-50 px-3 py-2.5 text-left dark:bg-gray-700/60"
            >
              <span className="flex items-center gap-2 text-[11.5px] text-gray-500 dark:text-gray-400">
                <span className="tabular-nums">{when(r.created_at)}</span>
                {r.sender && <span className="min-w-0 truncate">{r.sender}</span>}
                {r.status && STATUS[r.status] && <span className="ml-auto shrink-0">{STATUS[r.status]}</span>}
              </span>
              <span className="mt-0.5 block whitespace-pre-wrap break-words text-[13px] leading-snug text-gray-800 line-clamp-4 dark:text-gray-100">
                {(r.raw_sms ?? '').trim()}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

interface AssetOption {
  name: string;
  used: number;
  balance: number;
  isDebt: boolean;
  /** 자산 화면의 그룹 */
  groupKey: string;
  groupName: string;
  groupIcon: string;
  groupOrder: number;
  /** 자산 화면에서 숨긴 계좌 */
  hidden: boolean;
}

/** 검색용: 대소문자·공백 무시 */
const searchKey = (v: string) => v.toLowerCase().replace(/\s+/g, '');

/** 자주 쓰는 자산으로 따로 보여 줄 개수 */
const FREQUENT_COUNT = 6;

/**
 * 자산 선택 목록 — 자산 화면과 같은 그룹·같은 순서. 맨 위에 자주 쓰는 자산, 검색.
 * 숨긴 계좌와 1년간 안 쓰고 잔액 0인 계좌는 접어 둠.
 * options 는 이미 그룹 순서 → 그룹 안 순서로 정렬돼 있음.
 */
function AssetPickerList({ options, current, onPick }: { options: AssetOption[]; current: string; onPick: (name: string) => void }) {
  const [query, setQuery] = useState('');
  const [showStale, setShowStale] = useState(false);
  const q = searchKey(query);

  // 접어 두는 계좌: 자산 화면에서 숨겼거나, 1년간 안 쓰고 잔액 0 (지금 고른 자산은 항상 보임)
  const isStale = (o: AssetOption) => (o.hidden || (o.used === 0 && o.balance === 0)) && o.name !== current;

  const sections = useMemo(() => {
    const byGroup = (items: AssetOption[], prefix: string) => {
      const list: { key: string; title: string; items: AssetOption[] }[] = [];
      for (const o of items) {
        let sec = list[list.length - 1];
        if (!sec || sec.key !== prefix + o.groupKey) {
          sec = { key: prefix + o.groupKey, title: `${o.groupIcon ? `${o.groupIcon} ` : ''}${o.groupName}`, items: [] };
          list.push(sec);
        }
        sec.items.push(o);
      }
      return list;
    };
    if (q) {
      // 검색 중에는 접어 둔 자산까지 모두, 그룹별로
      return byGroup(options.filter((o) => searchKey(o.name).includes(q)), 'q-');
    }
    const live = options.filter((o) => !isStale(o));
    const frequent = [...live].filter((o) => o.used > 0).sort((a, b) => b.used - a.used).slice(0, FREQUENT_COUNT);
    return [
      ...(frequent.length > 0 ? [{ key: 'frequent', title: '자주 쓰는 자산', items: frequent }] : []),
      ...byGroup(live, 'g-'),
      ...(showStale ? [{ key: 'stale', title: '숨긴·안 쓰는 자산', items: options.filter(isStale) }] : []),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, q, current, showStale]);

  const staleCount = options.filter(isStale).length;
  const empty = sections.every((sec) => sec.items.length === 0);

  return (
    <>
      {/* 검색 */}
      <div className="sticky top-0 z-[1] -mx-3 bg-white px-3 pb-2 dark:bg-gray-800">
        <div className="relative">
          <IconSearch size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true" />
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // 엔터로 거래 폼이 저장되지 않게 — 결과가 하나면 그 자산을 고름
              if (e.key !== 'Enter') return;
              e.preventDefault();
              const hits = sections.flatMap((sec) => sec.items);
              if (q && hits.length === 1) onPick(hits[0].name);
            }}
            placeholder="자산 이름 검색"
            aria-label="자산 이름 검색"
            className="w-full rounded-xl border border-transparent bg-gray-100 py-2.5 pl-9 pr-9 text-base text-gray-900 outline-none placeholder:text-gray-400 focus:border-blue-400 focus:bg-white dark:bg-gray-700 dark:text-white dark:focus:bg-gray-900 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="검색어 지우기"
              className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-gray-400"
            >
              <IconX size={15} />
            </button>
          )}
        </div>
      </div>

      {empty && (
        <p className="py-10 text-center text-sm text-gray-400 dark:text-gray-500">
          {q ? `'${query.trim()}'에 맞는 자산이 없어요` : '자산이 없어요'}
        </p>
      )}

      {sections.map((sec) => (
        <section key={sec.key} className="mb-3">
          {sec.title && (
            <h3 className="mb-1 px-1 text-[12px] font-semibold text-gray-500 dark:text-gray-400">
              {sec.title} <span className="font-normal tabular-nums text-gray-400 dark:text-gray-500">{sec.items.length}</span>
            </h3>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            {sec.items.map((o) => {
              const active = current === o.name;
              const dim = (o.hidden || (o.used === 0 && o.balance === 0)) && !active;
              return (
                <button
                  key={o.name}
                  type="button"
                  onClick={() => onPick(o.name)}
                  title={o.name}
                  aria-pressed={active}
                  className={`flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-left text-[13px] leading-snug break-all ${
                    active
                      ? 'bg-gray-900 font-semibold text-white dark:bg-gray-100 dark:text-gray-900'
                      : `bg-gray-50 dark:bg-gray-700/60 ${dim ? 'text-gray-400 dark:text-gray-500' : 'text-gray-800 dark:text-gray-100'}`
                  }`}
                >
                  <span className="min-w-0 flex-1 line-clamp-2">{o.name}</span>
                  {/* 접어 둔 구역·검색 결과에서는 숨긴 계좌를 따로 표시 */}
                  {o.hidden && (
                    <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium ${active ? 'bg-white/20 dark:bg-gray-900/10' : 'bg-gray-200 text-gray-500 dark:bg-gray-600 dark:text-gray-300'}`}>숨김</span>
                  )}
                  {active && <IconCheck size={15} stroke={2.5} className="shrink-0" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </section>
      ))}

      {!q && (staleCount > 0 || showStale) && (
        <button type="button" onClick={() => setShowStale((v) => !v)} className="w-full py-2 text-center text-[12px] text-gray-500 dark:text-gray-400">
          {showStale ? '숨긴·안 쓰는 자산 접기' : `숨긴·안 쓰는 자산 ${staleCount}개 더 보기`}
        </button>
      )}
    </>
  );
}
