'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { IconChevronDown, IconCreditCard, IconX } from '@tabler/icons-react';
import { getSupabase } from '../../lib/supabase';
import { useAuth } from './AuthProvider';
import { AssetPickerList, buildAssetOptions, mostUsedAsset, type AssetGroupData } from '../ledger/components/AssetPicker';
import type { AssetCategory, AssetMapping } from '../assets/assetGroups';
import { categoryIcon } from '../ledger/ledgerUtils';
import type { PendingTransaction, TransactionType } from '../../types/pending_transaction';

interface PendingSmsPopupProps {
  item: PendingTransaction;
  onConfirm: (id: string, updates: {
    transaction_type: TransactionType;
    category: string;
    /** 세부 분류 (없으면 null) */
    sub_category: string | null;
    asset: string;
    /** 이체일 때 입금 자산 */
    transfer_asset?: string | null;
    memo: string;
    amount: number;
  }) => Promise<void>;
  onTempSave: (id: string, updates: {
    transaction_type: TransactionType | null;
    /** 고른 분류 (안 골랐으면 빈 문자열) */
    category: string;
    asset: string;
    /** 사용처(가맹점) */
    item_name: string;
    /** 사용자가 덧붙인 메모만 (사용처 제외) */
    memo: string;
    amount: number;
  }) => Promise<void>;
  onSkip: (id: string) => void;
  /** 남은 건을 모두 나중에로 보관하고 팝업 닫기 */
  onSkipAll?: () => void;
  onDismiss: (id: string) => Promise<void>;
  /** 이 건을 포함해 남은 확인 대기 건수 */
  remaining?: number;
}

interface AssetBalance {
  asset_name: string;
  balance: number;
  is_debt: boolean;
}

interface CategoryRow {
  type: string;
  category: string;
  subcategory: string | null;
}

interface UsedRow {
  asset: string | null;
  transfer_asset: string | null;
  category: string | null;
  sub_category: string | null;
  transaction_type: string;
}

/** 같은 발신자(카드사)의 지난 등록을 몇 건까지 보고 기본 자산을 정할지 */
const SENDER_HISTORY_COUNT = 10;

const TYPES: { key: TransactionType; label: string; active: string }[] = [
  { key: 'expense', label: '지출', active: 'bg-white dark:bg-gray-700 text-red-600 dark:text-red-400 shadow-sm' },
  { key: 'income', label: '수입', active: 'bg-white dark:bg-gray-700 text-blue-600 dark:text-blue-400 shadow-sm' },
  { key: 'transfer', label: '이체', active: 'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 shadow-sm' },
];

const won = (n: number) => new Intl.NumberFormat('ko-KR').format(n);

/** 서버(card-ingest)가 배당 알림에 넣어 주는 요약 메모: "세후 N원" */
const AUTO_DIVIDEND_NOTE = /^세후 [\d,]+원$/;

/** 문자 원문을 한 줄로 (가계부 메모는 줄바꿈 없이 저장) */
function oneLine(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
}

/** 저장된 memo 에서 사용자가 덧붙인 메모만 꺼냄 (카드 수신 시 memo = 가맹점명으로 들어옴) */
function splitNote(item: PendingTransaction): string {
  const memo = (item.memo ?? '').trim();
  const place = (item.item_name ?? '').trim();
  let note = memo;
  if (!memo || memo === place) note = '';
  else if (place && memo.startsWith(place + ' · ')) note = memo.slice(place.length + 3);
  // 받은 문자(원문) 전체를 메모 기본값으로 넣는다 — 카드 결제 알림은 메모가 비어 있을 때,
  // 배당 알림은 비었거나 서버 요약("세후 N원")일 때. 사용자가 임시저장으로 직접 고친 메모는 그대로 둔다
  const raw = (item.raw_sms ?? '').trim();
  if (raw && (!note || (item.parsed_data?.kind === 'dividend' && AUTO_DIVIDEND_NOTE.test(note)))) {
    return oneLine(raw);
  }
  return note;
}

/** 가계부에 들어갈 메모 = 사용처 · 메모 */
export function composeMemo(place: string, note: string): string {
  return [place.trim(), note.trim()].filter(Boolean).join(' · ');
}

const inputCls =
  'w-full rounded-xl bg-gray-50 dark:bg-gray-800 border border-transparent px-3 py-2.5 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 outline-none focus:bg-white dark:focus:bg-gray-900 focus:border-blue-400 dark:focus:border-blue-600 transition';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-medium text-gray-500 dark:text-gray-400">{label}</span>
      {children}
    </label>
  );
}

/** 자산 고르기 칸 — 누르면 선택판이 열림. 긴 이름도 두 줄까지 다 보이게 */
function AssetField({ label, value, placeholder, onOpen }: { label: string; value: string; placeholder: string; onOpen: () => void }) {
  return (
    <div className="min-w-0">
      <span className="mb-1 block text-[12px] font-medium text-gray-500 dark:text-gray-400">{label}</span>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onOpen(); }}
        aria-haspopup="dialog"
        className={`${inputCls} flex min-h-[42px] items-center gap-2 text-left`}
      >
        <span className={`min-w-0 flex-1 break-all line-clamp-2 ${value ? 'font-medium' : 'text-gray-400'}`}>{value || placeholder}</span>
        <IconChevronDown size={16} className="shrink-0 text-gray-400" aria-hidden="true" />
      </button>
    </div>
  );
}

export function PendingSmsPopup({ item, onConfirm, onTempSave, onSkip, onSkipAll, onDismiss, remaining = 1 }: PendingSmsPopupProps) {
  const { user: authUser } = useAuth();
  const [type, setType] = useState<TransactionType | null>(item.transaction_type ?? null);
  const [selectedAsset, setSelectedAsset] = useState<string>('');
  /** 이체일 때 입금 자산 */
  const [transferAsset, setTransferAsset] = useState<string>('');
  /** 열려 있는 자산 선택판 (없으면 null) */
  const [picker, setPicker] = useState<'asset' | 'transfer' | 'category' | null>(null);
  // 사용자가 자산을 직접 고른 뒤에는 기본값으로 덮어쓰지 않는다
  const assetTouchedRef = useRef(false);
  const [place, setPlace] = useState<string>(item.item_name ?? '');
  const [note, setNote] = useState<string>(() => splitNote(item));
  const [amount, setAmount] = useState<number>(() => Number(item.amount ?? 0));
  const [loading, setLoading] = useState(false);
  const [showRawSms, setShowRawSms] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const [assetList, setAssetList] = useState<AssetBalance[]>([]);
  const [assetsLoaded, setAssetsLoaded] = useState(false);
  // 자산 화면의 그룹·순서·숨김 설정 — 선택판을 자산 화면과 같은 모양으로
  const [assetGroupData, setAssetGroupData] = useState<AssetGroupData>({ categories: [], mappings: [] });
  /** 같은 발신자의 지난 알림을 주로 어느 자산으로 등록했는지 (undefined = 아직 찾는 중, '' = 기록 없음) */
  const [senderAsset, setSenderAsset] = useState<string | undefined>(undefined);

  const isDividend = item.parsed_data?.kind === 'dividend';
  const suggestedSub =
    typeof item.parsed_data?.suggested_sub_category === 'string' ? (item.parsed_data.suggested_sub_category as string) : '';
  const [category, setCategory] = useState<string>(item.category ?? '');
  const [subCategory, setSubCategory] = useState<string>(suggestedSub);
  const [categoryRows, setCategoryRows] = useState<CategoryRow[]>([]);
  const [usedRows, setUsedRows] = useState<UsedRow[]>([]);
  const [categoriesLoaded, setCategoriesLoaded] = useState(false);
  // 사용자가 분류를 직접 고른 뒤에는 자동 추천으로 덮어쓰지 않는다
  const categoryTouchedRef = useRef(false);

  useEffect(() => {
    if (assetsLoaded) return;
    const load = async () => {
      const supabase = getSupabase();
      if (!supabase) { setAssetsLoaded(true); return; }
      const user = authUser;
      if (!user) return; // 로그인 확인되면 다시 시도
      const [{ data, error }, groupRes, mapRes] = await Promise.all([
        supabase.rpc('get_asset_balances', { p_user_id: user.id }),
        supabase.from('asset_categories').select('id, name, type, sort_order').eq('user_id', user.id).order('sort_order'),
        supabase.from('asset_category_mappings').select('asset_name, category_id, is_hidden, sort_order').eq('user_id', user.id),
      ]);
      if (!error && data) setAssetList(data);
      // 그룹 설정을 못 읽어도 선택판은 이름 자동 분류로 보임
      setAssetGroupData({
        categories: (groupRes.data ?? []) as AssetCategory[],
        mappings: (mapRes.data ?? []) as AssetMapping[],
      });
      setAssetsLoaded(true);
    };
    load();
  }, [assetsLoaded, authUser]);

  // 분류 목록 + 같은 사용처의 지난 분류 추천
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) { setCategoriesLoaded(true); return; }
    if (!authUser) return;
    let alive = true;
    const load = async () => {
      const { data, error } = await supabase.rpc('get_active_categories', { p_user_id: authUser.id, p_type: null });
      if (!alive) return;
      const rows: CategoryRow[] = !error && data ? (data as CategoryRow[]) : [];
      // 분류표(transaction_categories)가 비어 있어도 고를 수 있게, 가계부 입력 폼처럼
      // 최근 1년 동안 실제로 쓴 분류·세부 분류를 함께 넣는다 (많이 쓴 순)
      const since = new Date(Date.now() - 365 * 86400000).toISOString();
      const used: UsedRow[] = [];
      for (let off = 0; off < 5000; off += 1000) {
        const { data: page, error: uErr } = await supabase
          .from('transactions')
          .select('asset, transfer_asset, category, sub_category, transaction_type')
          .eq('user_id', authUser.id)
          .gte('date', since)
          .order('date', { ascending: false })
          .range(off, off + 999);
        if (uErr || !page) break;
        used.push(...(page as UsedRow[]));
        if (page.length < 1000) break;
      }
      if (!alive) return;
      setCategoryRows(rows);
      setUsedRows(used);
      setCategoriesLoaded(true);

      // 배당 알림은 서버가 지난 기록으로 이미 분류를 골라 둠
      const merchant = (item.item_name ?? '').trim();
      if (isDividend || !merchant) return;
      const pattern = merchant.replace(/[\\%_]/g, (ch) => `\\${ch}`) + '%';
      const { data: past } = await supabase
        .from('transactions')
        .select('category, sub_category')
        .eq('user_id', authUser.id)
        .ilike('memo', pattern)
        .order('date', { ascending: false })
        .limit(1);
      const last = past?.[0] as { category: string | null; sub_category: string | null } | undefined;
      const lastCategory = (last?.category ?? '').trim();
      if (!alive || categoryTouchedRef.current || !lastCategory || ['자산이체', '잔액수정'].includes(lastCategory)) return;
      setCategory(lastCategory);
      setSubCategory((last?.sub_category ?? '').trim());
    };
    load();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser, item.id]);

  // 유형에 맞는 분류 목록 (지금 고른 값이 목록에 없으면 맨 앞에 넣어 보이게)
  const categoryOptions = useMemo(() => {
    const dbType = type === 'income' ? 'income' : 'expense';
    const usedType = type === 'income' ? '수입' : '지출';
    const mains = new Map<string, { used: number; subs: Map<string, number> }>();
    const touch = (mainRaw: string | null, subRaw: string | null, used: number) => {
      const main = (mainRaw ?? '').trim();
      if (!main || main === '자산이체' || main === '잔액수정') return;
      const e = mains.get(main) ?? { used: 0, subs: new Map<string, number>() };
      e.used += used;
      const sub = (subRaw ?? '').trim();
      if (sub) e.subs.set(sub, (e.subs.get(sub) ?? 0) + used);
      mains.set(main, e);
    };
    for (const r of categoryRows) if (r.type === dbType) touch(r.category, r.subcategory, 0);
    for (const u of usedRows) if (u.transaction_type === usedType) touch(u.category, u.sub_category, 1);
    return [...mains.entries()]
      .map(([name, e]) => ({
        name,
        used: e.used,
        subs: [...e.subs.entries()].sort((x, y) => y[1] - x[1]).map(([n]) => n),
      }))
      .sort((x, y) => y.used - x.used || x.name.localeCompare(y.name, 'ko'));
  }, [categoryRows, usedRows, type]);

  const knownCategory = categoryOptions.some((c) => c.name === category);
  const subOptions = useMemo(() => {
    const subs = categoryOptions.find((c) => c.name === category)?.subs ?? [];
    return subCategory && !subs.includes(subCategory) ? [subCategory, ...subs] : subs;
  }, [categoryOptions, category, subCategory]);

  // 자산 선택판 목록 — 가계부 거래 입력 폼과 같은 그룹·순서·자주 쓰는 자산
  const assetOptions = useMemo(() => buildAssetOptions(assetList, usedRows, assetGroupData), [assetList, usedRows, assetGroupData]);

  // 같은 발신자(카드사)의 지난 알림을 어느 자산으로 등록했는지 — 최근 몇 건 중 가장 많이 고른 자산
  // (체크카드는 출금 계좌, 신용카드는 카드 계좌처럼 카드사마다 다르게 쓰는 것을 그대로 따라감)
  useEffect(() => {
    const supabase = getSupabase();
    const sender = (item.sender ?? '').trim();
    if (!supabase || isDividend || !sender) { setSenderAsset(''); return; }
    if (!authUser) return;
    let alive = true;
    setSenderAsset(undefined);
    const load = async () => {
      let found = '';
      try {
        const { data: past } = await supabase
          .from('pending_transactions')
          .select('transaction_date, transaction_time, amount')
          .eq('user_id', authUser.id)
          .eq('status', 'confirmed')
          .eq('sender', sender)
          .not('transaction_date', 'is', null)
          .order('created_at', { ascending: false })
          .limit(SENDER_HISTORY_COUNT);
        const keys = ((past ?? []) as { transaction_date: string; transaction_time: string | null; amount: number | null }[])
          // 등록할 때 넣는 날짜와 같은 식 (PendingInbox.handleConfirmPending)
          .map((p) => ({ at: new Date(`${p.transaction_date}T${p.transaction_time || '00:00:00'}+09:00`).getTime(), amount: Number(p.amount ?? 0) }))
          .filter((k) => Number.isFinite(k.at));
        if (keys.length > 0) {
          const { data: txs } = await supabase
            .from('transactions')
            .select('date, amount, asset')
            .eq('user_id', authUser.id)
            .in('date', [...new Set(keys.map((k) => new Date(k.at).toISOString()))]);
          const votes = new Map<string, number>();
          for (const k of keys) {
            const tx = ((txs ?? []) as { date: string; amount: number; asset: string | null }[])
              .find((t) => new Date(t.date).getTime() === k.at && Number(t.amount) === k.amount);
            const name = (tx?.asset ?? '').trim();
            if (name) votes.set(name, (votes.get(name) ?? 0) + 1);
          }
          // 표가 같으면 더 최근에 고른 쪽 (Map 은 넣은 순서 = 최근 순)
          found = [...votes.entries()].reduce<[string, number] | null>((best, v) => (!best || v[1] > best[1] ? v : best), null)?.[0] ?? '';
        }
      } catch {
        found = '';
      }
      if (alive) setSenderAsset(found);
    };
    load();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser, item.id, item.sender]);

  // 다른 건으로 넘어갈 때만 초기화
  useEffect(() => {
    setType(item.transaction_type ?? null);
    setPlace(item.item_name ?? '');
    setNote(splitNote(item));
    setAmount(Number(item.amount ?? 0));
    setShowRawSms(false);
    setSelectedAsset('');
    setTransferAsset('');
    setPicker(null);
    assetTouchedRef.current = false;
    setCategory(item.category ?? '');
    setSubCategory(suggestedSub);
    categoryTouchedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  // 자산 기본값 (사용자가 고르기 전까지만)
  // · 배당 알림: 서버가 추천한 자산(sender)
  // · 카드 알림: 같은 카드사의 지난 알림을 주로 등록한 자산 → 카드사 이름과 같은 자산 → 가장 자주 쓴 자산
  useEffect(() => {
    if (assetTouchedRef.current || selectedAsset) return;
    if (!assetsLoaded || assetOptions.length === 0) return;
    const sender = (item.sender ?? '').trim();
    const bySender = sender
      ? assetOptions.find((o) => sender.includes(o.name) || o.name.includes(sender))
      : undefined;
    if (isDividend) {
      if (bySender) setSelectedAsset(bySender.name);
      return;
    }
    // 지난 등록 기록·사용 기록을 다 읽은 뒤에 한 번에 정한다 (먼저 온 값으로 굳지 않게)
    if (senderAsset === undefined || !categoriesLoaded) return;
    const byHistory = senderAsset ? assetOptions.find((o) => o.name === senderAsset) : undefined;
    const match = byHistory ?? bySender ?? mostUsedAsset(assetOptions) ?? undefined;
    if (match) setSelectedAsset(match.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetsLoaded, assetOptions, senderAsset, categoriesLoaded, item.id, item.sender]);

  // 메모 칸 자동 높이
  useEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [note]);

  const dateTimeDisplay = useMemo(() => {
    const d = item.transaction_date ? item.transaction_date.slice(5).replace('-', '/') : '';
    const t = item.transaction_time ? item.transaction_time.slice(0, 5) : '';
    return [d, t].filter(Boolean).join(' ');
  }, [item.transaction_date, item.transaction_time]);

  const safeAmount = Number.isFinite(amount) && amount > 0 ? amount : 0;
  const memo = composeMemo(place, note);

  const handleSubmit = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!type) { alert('거래 유형을 선택해주세요.'); return; }
    if (safeAmount <= 0) { alert('금액을 1원 이상 입력해주세요.'); return; }
    // 자산을 안 고르면 발신자 이름이 그대로 자산이 되어 없는 계좌가 생겼음 → 반드시 고르게
    if (!selectedAsset) { alert('자산을 골라주세요.'); setPicker('asset'); return; }
    if (type === 'transfer' && !transferAsset) { alert('입금 자산을 골라주세요.'); setPicker('transfer'); return; }
    if (type === 'transfer' && transferAsset === selectedAsset) { alert('출금 자산과 입금 자산이 같아요.'); return; }
    setLoading(true);
    try {
      await onConfirm(item.id, {
        transaction_type: type,
        category: type === 'transfer' ? '자산이체' : category || item.category || '기타',
        sub_category: type === 'transfer' ? null : subCategory || null,
        asset: selectedAsset,
        transfer_asset: type === 'transfer' ? transferAsset : null,
        memo,
        amount: safeAmount,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleTempSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setLoading(true);
    try {
      await onTempSave(item.id, {
        transaction_type: type,
        category: type === 'transfer' ? '' : category,
        asset: selectedAsset || item.sender || 'SMS',
        item_name: place.trim(),
        memo: note.trim(),
        amount: safeAmount,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSkip = (e: React.MouseEvent) => {
    e.stopPropagation();
    onSkip(item.id);
  };

  const handleSkipAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    onSkipAll?.();
  };

  const handleDismiss = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm('이 알림을 삭제할까요?')) return;
    setLoading(true);
    try {
      await onDismiss(item.id);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center" style={{ pointerEvents: 'auto' }}>
      {/* 배경 누르면 나중에 */}
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={handleSkip} />

      <div
        className="relative w-full max-w-[400px] px-3 pb-3 sm:pb-0 animate-[popIn_0.22s_ease-out]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="rounded-3xl bg-white dark:bg-gray-900 shadow-2xl overflow-hidden max-h-[88vh] overflow-y-auto">
          {/* 헤더 */}
          <div className="flex items-center gap-2 px-5 pt-4">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">
              <IconCreditCard size={16} stroke={1.8} aria-hidden="true" />
            </span>
            <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">{item.sender || '알 수 없는 발신자'}</span>
            {dateTimeDisplay && (
              <span className="text-xs text-gray-400 dark:text-gray-500 tabular-nums">{dateTimeDisplay}</span>
            )}
            <span className="ml-auto flex items-center gap-1">
              {remaining > 1 && (
                <span className="rounded-full bg-gray-100 dark:bg-gray-800 px-2 py-0.5 text-[11px] font-medium text-gray-500 dark:text-gray-400 tabular-nums">
                  남은 {remaining}건
                </span>
              )}
              <button
                type="button"
                onClick={handleSkip}
                className="-mr-2 flex h-8 w-8 items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
                aria-label="나중에 보기"
                title="나중에"
              >
                <IconX size={18} stroke={1.8} />
              </button>
            </span>
          </div>

          {/* 금액 + 사용처 */}
          <div className="px-5 pt-3 pb-4">
            <div className="text-[28px] font-bold leading-tight tracking-tight text-gray-900 dark:text-white tabular-nums">
              {item.amount !== null ? `${won(Number(item.amount))}원` : '금액 정보 없음'}
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
              <span className="truncate">{place.trim() || item.item_name || '사용처 정보 없음'}</span>
              {item.raw_sms && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setShowRawSms((v) => !v); }}
                  className="shrink-0 inline-flex items-center gap-0.5 text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                  aria-expanded={showRawSms}
                >
                  원문
                  <IconChevronDown size={13} className={`transition-transform ${showRawSms ? 'rotate-180' : ''}`} />
                </button>
              )}
            </div>
            {item.amount_before_tax !== null && item.amount_before_tax !== item.amount && (
              <div className="mt-0.5 text-xs text-gray-400">세전 {won(Number(item.amount_before_tax))}원</div>
            )}
            {showRawSms && (
              <div className="mt-2 rounded-xl bg-gray-50 dark:bg-gray-800 p-3 text-xs leading-relaxed text-gray-500 dark:text-gray-400 whitespace-pre-wrap break-all">
                {item.raw_sms}
              </div>
            )}
          </div>

          <div className="space-y-3 px-5 pb-4">
            {/* 거래 유형 */}
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-gray-100 dark:bg-gray-800 p-1" role="radiogroup" aria-label="거래 유형">
              {TYPES.map(({ key, label, active }) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={type === key}
                  onClick={(e) => { e.stopPropagation(); setType(key); }}
                  className={`rounded-lg py-2 text-sm font-semibold transition ${
                    type === key ? active : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* 자산 — 가계부 거래 입력과 같은 선택판 (자산 화면의 그룹·순서, 검색) */}
            <div className={type === 'transfer' ? 'grid grid-cols-2 gap-2' : ''}>
              <AssetField
                label={type === 'transfer' ? '출금 자산' : type === 'income' ? '입금 자산' : '결제수단'}
                value={selectedAsset}
                placeholder={assetsLoaded ? '자산 선택' : '불러오는 중…'}
                onOpen={() => setPicker('asset')}
              />
              {type === 'transfer' && (
                <AssetField
                  label="입금 자산"
                  value={transferAsset}
                  placeholder={assetsLoaded ? '자산 선택' : '불러오는 중…'}
                  onOpen={() => setPicker('transfer')}
                />
              )}
            </div>

            <div className="grid grid-cols-[2fr_3fr] gap-2">
              <Field label="금액">
                <div className="relative">
                  <input
                    type="number"
                    inputMode="numeric"
                    value={Number.isFinite(amount) ? amount : 0}
                    onChange={(e) => setAmount(parseInt(e.target.value || '0', 10))}
                    className={`${inputCls} pr-8 font-semibold tabular-nums`}
                    placeholder="0"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-400">원</span>
                </div>
              </Field>
              <Field label="사용처">
                <input
                  type="text"
                  value={place}
                  onChange={(e) => setPlace(e.target.value)}
                  className={inputCls}
                  placeholder="어디에서 썼나요"
                />
              </Field>
            </div>

            {/* 분류 — 가계부 거래 입력과 같은 격자 선택판 (분류 + 세부 분류) */}
            {type !== 'transfer' && (
              <AssetField
                label="분류"
                value={category ? `${categoryIcon(category)} ${category}${subCategory ? ` · ${subCategory}` : ''}` : ''}
                placeholder={categoriesLoaded ? '분류 선택' : '불러오는 중…'}
                onOpen={() => setPicker('category')}
              />
            )}

            <Field label="메모">
              <textarea
                ref={noteRef}
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={`${inputCls} resize-none leading-relaxed`}
                placeholder="메모 추가 (예: 팀 점심, 선물)"
              />
            </Field>
          </div>

          {/* 버튼 */}
          <div className="border-t border-gray-100 dark:border-gray-800 px-5 pt-3 pb-4">
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!type || loading}
              className="w-full rounded-xl bg-gray-900 dark:bg-gray-100 py-3 text-[15px] font-bold text-white dark:text-gray-900 transition-colors hover:bg-gray-800 dark:hover:bg-white disabled:bg-gray-200 disabled:text-gray-400 dark:disabled:bg-gray-800"
            >
              {loading ? '처리 중…' : '가계부에 등록'}
            </button>
            <div className="mt-1.5 grid grid-cols-3 text-sm font-medium">
              <button
                type="button"
                onClick={handleTempSave}
                disabled={loading}
                className="rounded-lg py-2 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
              >
                임시저장
              </button>
              <button
                type="button"
                onClick={handleSkip}
                disabled={loading}
                className="rounded-lg py-2 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
              >
                나중에
              </button>
              <button
                type="button"
                onClick={handleDismiss}
                disabled={loading}
                className="rounded-lg py-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
              >
                삭제
              </button>
            </div>
            {remaining > 1 && onSkipAll && (
              <button
                type="button"
                onClick={handleSkipAll}
                disabled={loading}
                className="mt-1 w-full rounded-lg bg-gray-100 dark:bg-gray-800 py-2.5 text-sm font-semibold text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                전체 나중에 · 남은 {remaining}건 닫기
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 자산·분류 선택판 — 팝업 위에 뜨는 아래쪽 시트 */}
      {picker && (
        <div className="fixed inset-0 z-[210] flex items-end justify-center" onClick={(e) => { e.stopPropagation(); setPicker(null); }}>
          <div className="absolute inset-0 bg-black/30" />
          <div
            className={`relative flex w-full max-w-[412px] flex-col rounded-t-2xl bg-white dark:bg-gray-800 ${picker === 'category' ? 'max-h-[88vh] min-h-[50vh]' : 'h-[88vh]'}`}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label={picker === 'category' ? '분류 선택' : '자산 선택'}
          >
            <div className="flex items-center justify-between px-4 pt-3 pb-2">
              <p className="text-[15px] font-bold text-gray-900 dark:text-white">
                {picker === 'category' ? '분류' : picker === 'transfer' ? '입금 자산' : type === 'transfer' ? '출금 자산' : type === 'income' ? '입금 자산' : '결제수단'}
              </p>
              <button type="button" onClick={() => setPicker(null)} aria-label="닫기" className="flex h-8 w-8 items-center justify-center rounded-full bg-gray-100 text-gray-500 dark:bg-gray-700">
                <IconX size={16} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
              {picker === 'category' ? (
                <>
                  <div className="grid grid-cols-4 gap-1">
                    {(category && !knownCategory ? [{ name: category, subs: [] as string[] }, ...categoryOptions] : categoryOptions).map((c) => {
                      const active = category === c.name;
                      return (
                        <button
                          key={c.name}
                          type="button"
                          onClick={() => {
                            categoryTouchedRef.current = true;
                            if (category !== c.name) setSubCategory('');
                            setCategory(c.name);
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
                  {!categoriesLoaded && categoryOptions.length === 0 && (
                    <p className="py-10 text-center text-sm text-gray-400">불러오는 중…</p>
                  )}
                  {category && subOptions.length > 0 && (
                    <div className="mt-3">
                      <p className="mb-1 text-[12px] text-gray-500 dark:text-gray-400">{category} 세부 분류</p>
                      <div className="flex flex-wrap gap-1">
                        {['', ...subOptions].map((sub) => {
                          const active = subCategory === sub;
                          return (
                            <button
                              key={sub || '__none'}
                              type="button"
                              onClick={() => {
                                categoryTouchedRef.current = true;
                                setSubCategory(sub);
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
                  )}
                </>
              ) : (
                <AssetPickerList
                  key={picker}
                  options={assetOptions.filter((o) => picker !== 'transfer' || o.name !== selectedAsset)}
                  current={picker === 'transfer' ? transferAsset : selectedAsset}
                  onPick={(name) => {
                    assetTouchedRef.current = true;
                    if (picker === 'transfer') setTransferAsset(name);
                    else {
                      setSelectedAsset(name);
                      if (name === transferAsset) setTransferAsset('');
                    }
                    setPicker(null);
                  }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      <style>{`
        @keyframes popIn {
          from { transform: translateY(12px) scale(0.98); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
      `}</style>
    </div>
  );
}
