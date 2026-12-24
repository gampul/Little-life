'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchAssets, financeKeys, invalidateFinance } from '../../lib/financeQueries';
import { IconAdjustmentsHorizontal, IconChevronLeft, IconChevronRight, IconCopy, IconPencil, IconPlus } from '@tabler/icons-react';
import { AuthGuard } from '../components/AuthGuard';
import { useAuth } from '../components/AuthProvider';
import { getSupabase } from '../../lib/supabase';
import { APP_HORIZONTAL_CONTAINER } from '../components/container';
import { CategoryManager } from './components/CategoryManager';
import { CardPaymentSheet } from './components/CardPaymentSheet';
import { AssetEditSheet } from './components/AssetEditSheet';
import { CARD_PAYMENT_DAY, HIDE_ZERO_KEY, excludedFromTotal, hiddenAssetNames, isCardAccount, makeAssetSorter, makeGroupResolver, type AssetBalance, type AssetCategory, type AssetMapping } from './assetGroups';
import { kstMonthStartIso, kstTimeLabel, kstYmd, won } from '../ledger/ledgerUtils';
import { TransactionForm, kstDateString, type EditableTransaction, type TransactionData } from '../ledger/components/TransactionForm';

type Category = AssetCategory;
type Mapping = AssetMapping;

interface Group {
  key: string;
  name: string;
  icon: string;
  order: number;
  items: AssetBalance[];
  total: number;
  /** 숨긴 계좌 수 (합계에는 포함) */
  hidden: number;
}

interface AssetTx {
  id: string;
  date: string;
  transaction_type: string;
  category: string | null;
  sub_category: string | null;
  amount: number;
  memo: string | null;
  asset: string;
  transfer_asset: string | null;
}

const currentYm = () => kstYmd(new Date().toISOString()).slice(0, 7);

function amountColor(v: number) {
  if (v > 0) return 'text-blue-600 dark:text-blue-400';
  if (v < 0) return 'text-red-500 dark:text-red-400';
  return 'text-gray-900 dark:text-gray-100';
}

export default function AssetsPage() {
  const supabase = getSupabase();
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const [hideZero, setHideZero] = useState(false);
  const [openAsset, setOpenAsset] = useState<string | null>(null);
  // 펼친 계좌의 거래내역 — 연 단위로 조회. 캐시 키는 "계좌|YYYY"
  const [openYm, setOpenYm] = useState<string | null>(null);
  const openRef = useRef<string | null>(null); // 조회 중에 다른 계좌를 열었는지 확인용
  const [assetTx, setAssetTx] = useState<Record<string, AssetTx[] | 'loading'>>({});
  const [showGroups, setShowGroups] = useState(false);
  // 펼친 계좌에서 바로 거래 등록 (값 = 미리 골라 둘 계좌 이름)
  const [addFor, setAddFor] = useState<string | null>(null);
  // 카드 결제 창 (값 = 결제할 카드 계좌)
  const [payCard, setPayCard] = useState<AssetBalance | null>(null);
  // 계좌 편집 창 (이름·메모·금액·합계 반영)
  const [editAsset, setEditAsset] = useState<AssetBalance | null>(null);

  useEffect(() => {
    try { setHideZero(localStorage.getItem(HIDE_ZERO_KEY) === '1'); } catch {}
  }, []);

  // 잔액·그룹 — React Query 캐시 (다시 열면 바로 표시, 오래됐으면 뒤에서 새로 받음)
  const queryClient = useQueryClient();
  const assetsQ = useQuery({
    queryKey: financeKeys.assets(userId ?? ''),
    queryFn: () => fetchAssets(userId!),
    enabled: !!userId,
  });
  const balances = useMemo<AssetBalance[]>(() => assetsQ.data?.balances ?? [], [assetsQ.data]);
  const categories = useMemo<Category[]>(() => assetsQ.data?.categories ?? [], [assetsQ.data]);
  const mappings = useMemo<Mapping[]>(() => assetsQ.data?.mappings ?? [], [assetsQ.data]);
  const isLoading = assetsQ.isPending;
  if (assetsQ.error) console.error('잔액 로드 오류:', assetsQ.error);
  // 새 데이터가 오면 펼쳐 둔 계좌 거래내역 캐시도 비움
  useEffect(() => { setAssetTx({}); }, [assetsQ.dataUpdatedAt]);
  const load = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: financeKeys.assets(userId ?? '') });
  }, [queryClient, userId]);

  // 그룹 — 직접 정한 순서대로 (순서를 정하지 않은 자동 그룹은 그 뒤). 자산·부채 구분 없이 한 목록
  // 숨긴 계좌·0원 계좌는 목록에서만 빠지고 그룹 합계·상단 합계에는 그대로 들어감
  // 합계 반영을 끈 계좌는 반대로 목록에는 보이고 그룹 합계·상단 합계에서 빠짐
  const excluded = useMemo(() => excludedFromTotal(mappings), [mappings]);
  // 계좌 이름 아래 한 줄: 자산명 · 은행명 · 메모 (계좌번호는 펼쳤을 때만 보임)
  const memoByName = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of mappings) {
      const line = [x.product_name?.trim(), x.bank_name?.trim(), x.memo?.trim()].filter(Boolean).join(' · ');
      if (line) m.set(x.asset_name, line);
    }
    return m;
  }, [mappings]);
  const accountByName = useMemo(() => {
    const m = new Map<string, { bank: string; number: string }>();
    for (const x of mappings) {
      const number = x.account_number?.trim();
      if (number) m.set(x.asset_name, { bank: x.bank_name?.trim() ?? '', number });
    }
    return m;
  }, [mappings]);
  const [copied, setCopied] = useState<string | null>(null);
  const copyAccount = async (name: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(name);
      setTimeout(() => setCopied((c) => (c === name ? null : c)), 1500);
    } catch {}
  };
  const groups = useMemo(() => {
    const { groupOf } = makeGroupResolver(categories, mappings);
    const hiddenNames = hiddenAssetNames(mappings);
    const map = new Map<string, Group>();
    for (const a of balances) {
      const g = groupOf(a.asset_name);
      const cur = map.get(g.key) ?? { key: g.key, name: g.name, icon: g.icon, order: g.order, items: [], total: 0, hidden: 0 };
      if (!excluded.has(a.asset_name)) cur.total += a.balance;
      if (hiddenNames.has(a.asset_name)) cur.hidden += 1;
      else if (!(hideZero && a.balance === 0)) cur.items.push(a);
      map.set(g.key, cur);
    }
    const sorter = makeAssetSorter(mappings);
    const list = [...map.values()].filter((g) => g.items.length > 0);
    list.forEach((g) => g.items.sort(sorter));
    list.sort((x, y) => x.order - y.order || x.name.localeCompare(y.name, 'ko'));
    return list;
  }, [balances, categories, mappings, hideZero, excluded]);
  const hiddenCount = useMemo(() => {
    const names = hiddenAssetNames(mappings);
    return balances.filter((a) => names.has(a.asset_name)).length;
  }, [balances, mappings]);

  // 신용카드 — 쓴 돈은 카드 계좌에 마이너스로 쌓이고(갚을 돈), 결제일에 통장에서 카드로 한 번에 이체
  const cards = useMemo(() => balances.filter((a) => isCardAccount(a.asset_name) && a.balance < 0), [balances]);
  const cardDue = useMemo(() => {
    const [y, m, d] = kstDateString().split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const left = d <= CARD_PAYMENT_DAY ? CARD_PAYMENT_DAY - d : daysInMonth - d + CARD_PAYMENT_DAY;
    return { left, month: d <= CARD_PAYMENT_DAY ? m : (m % 12) + 1 };
  }, []);

  // 상단 자산 / 부채 / 합계 — 가계부 앱과 같은 기준: 계좌 단위로 잔액이 양수면 자산, 음수면 부채
  // (그룹과 무관. 마이너스가 된 입출금 통장도 부채로 잡힘)
  const totals = useMemo(() => {
    let assets = 0;
    let debts = 0;
    for (const a of balances) {
      if (excluded.has(a.asset_name)) continue;
      if (a.balance > 0) assets += a.balance;
      else debts += -a.balance;
    }
    return { assets, debts, net: assets - debts };
  }, [balances, excluded]);

  // 한 계좌의 한 해 거래 전체 (KST 기준 1월 1일 00:00 ~ 다음 해 1월 1일 00:00). 1,000건씩 나눠 받음
  const loadMonth = async (name: string, yr: string) => {
    const key = `${name}|${yr}`;
    if (assetTx[key] || !supabase || !userId) return;
    setAssetTx((p) => ({ ...p, [key]: 'loading' }));
    const y = Number(yr);
    const safe = name.replace(/"/g, '\\"');
    const PAGE = 1000;
    const rows: AssetTx[] = [];
    for (let from = 0; from < 20000; from += PAGE) {
      const { data } = await supabase
        .from('transactions')
        .select('id, date, transaction_type, category, sub_category, amount, memo, asset, transfer_asset')
        .eq('user_id', userId)
        .or(`asset.eq."${safe}",transfer_asset.eq."${safe}"`)
        .gte('date', kstMonthStartIso(y, 1))
        .lt('date', kstMonthStartIso(y + 1, 1))
        .order('date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + PAGE - 1);
      rows.push(...((data ?? []) as AssetTx[]));
      if (!data || data.length < PAGE) break;
    }
    setAssetTx((p) => ({ ...p, [key]: rows }));
  };

  const toggleAsset = async (name: string) => {
    if (openAsset === name) { openRef.current = null; setOpenAsset(null); setOpenYm(null); return; }
    openRef.current = name;
    setOpenAsset(name);
    setOpenYm(null);
    if (!supabase || !userId) return;
    // 처음 펼칠 때는 마지막 거래가 있는 해부터 (거래가 없으면 올해)
    const safe = name.replace(/"/g, '\\"');
    const { data } = await supabase
      .from('transactions')
      .select('date')
      .eq('user_id', userId)
      .or(`asset.eq."${safe}",transfer_asset.eq."${safe}"`)
      .order('date', { ascending: false })
      .limit(1);
    if (openRef.current !== name) return;
    const cur = currentYm().slice(0, 4);
    const last = data?.[0]?.date ? kstYmd(data[0].date as string).slice(0, 4) : cur;
    const ym = last > cur ? cur : last;
    setOpenYm(ym);
    loadMonth(name, ym);
  };

  // 잔액을 새로 받아 캐시가 비워졌을 때, 펼쳐 둔 계좌의 달을 다시 불러온다
  useEffect(() => {
    if (!openAsset || !openYm || assetTx[`${openAsset}|${openYm}`]) return;
    loadMonth(openAsset, openYm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAsset, openYm, assetTx]);

  // 펼친 계좌에서 거래 등록 (가계부의 새 거래 추가와 같은 방식으로 저장)
  const handleAddSubmit = async (data: TransactionData) => {
    if (!supabase || !userId) throw new Error('로그인이 필요합니다');
    const dateIso = data.date === kstDateString()
      ? new Date().toISOString()
      : new Date(`${data.date}T00:00:00+09:00`).toISOString();
    const { error } = await supabase.from('transactions').insert({
      user_id: userId,
      date: dateIso,
      amount: data.amount,
      transaction_type: data.transaction_type,
      is_transfer: data.is_transfer,
      asset: data.asset,
      transfer_asset: data.transfer_asset || null,
      category: data.category,
      sub_category: data.sub_category || null,
      memo: data.memo || null,
      currency: 'KRW',
      source: 'app',
    });
    if (error) throw error;
    // 방금 등록한 거래가 보이도록 그 해로 옮기고, 잔액·가계부·통계 캐시를 새로 받음
    const ym = data.date.slice(0, 4);
    if (openAsset && ym <= currentYm().slice(0, 4)) setOpenYm(ym);
    setAssetTx({});
    invalidateFinance(queryClient);
  };

  // 펼친 계좌의 거래를 눌러 수정·삭제 (통계 화면과 같은 방식)
  const [editing, setEditing] = useState<EditableTransaction | null>(null);
  const openEdit = (t: AssetTx) => {
    const type = t.transaction_type === '수입' ? '수입' : t.transaction_type === '자산이체' ? '자산이체' : '지출';
    setEditing({
      id: t.id,
      date: t.date,
      amount: Number(t.amount) || 0,
      transaction_type: type,
      is_transfer: type === '자산이체',
      asset: t.asset || '',
      transfer_asset: t.transfer_asset,
      category: t.category || '',
      sub_category: t.sub_category,
      memo: t.memo,
    });
  };
  const handleEditSubmit = async (data: TransactionData) => {
    if (!supabase || !userId || !editing) throw new Error('로그인이 필요합니다');
    // 날짜 그대로면 시각 유지, 바꾸면 원래 시:분:초를 새 날짜에 붙임
    const kstTime = new Date(new Date(editing.date).getTime() + 9 * 3600 * 1000).toISOString().slice(11, 19);
    const dateIso = kstYmd(editing.date) === data.date
      ? editing.date
      : new Date(`${data.date}T${kstTime}+09:00`).toISOString();
    const { error } = await supabase
      .from('transactions')
      .update({
        date: dateIso,
        amount: data.amount,
        transaction_type: data.transaction_type,
        is_transfer: data.is_transfer,
        asset: data.asset,
        transfer_asset: data.transfer_asset || null,
        category: data.category,
        sub_category: data.sub_category || null,
        memo: data.memo || null,
      })
      .eq('id', editing.id)
      .eq('user_id', userId);
    if (error) throw error;
    setAssetTx({});
    invalidateFinance(queryClient);
  };
  const handleEditDelete = async (id: string) => {
    if (!supabase || !userId) return;
    const { error } = await supabase.from('transactions').delete().eq('id', id).eq('user_id', userId);
    if (error) throw error;
    setAssetTx({});
    invalidateFinance(queryClient);
  };

  const moveMonth = (name: string, n: number) => {
    if (!openYm) return;
    const ym = String(Number(openYm) + n);
    if (ym > currentYm().slice(0, 4)) return;
    setOpenYm(ym);
    loadMonth(name, ym);
  };

  return (
    <AuthGuard>
      <div className="min-h-screen bg-[rgb(254,252,247)] dark:bg-gray-900 pb-28">

        {/* 상단 고정: 제목 · 자산/부채/합계 */}
        <div className="sticky top-16 z-40 bg-[rgb(254,252,247)]/95 dark:bg-gray-900/95 backdrop-blur">
          <div className={APP_HORIZONTAL_CONTAINER}>
            <div className="flex items-center pt-2 pb-1">
              <h1 className="text-[17px] font-semibold text-gray-900 dark:text-white">자산</h1>
              <div className="ml-auto flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowGroups(true)}
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-gray-600 dark:text-gray-300"
                  aria-label="자산 설정"
                  title="자산 설정"
                >
                  <IconAdjustmentsHorizontal size={20} stroke={1.8} />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-3 border-y border-gray-200 dark:border-gray-700 py-2 text-center">
              <div>
                <div className="text-[12px] text-gray-500 dark:text-gray-400">자산</div>
                <div className="text-[15px] font-semibold tabular-nums text-blue-600 dark:text-blue-400">{isLoading ? '—' : won(totals.assets)}</div>
              </div>
              <div>
                <div className="text-[12px] text-gray-500 dark:text-gray-400">부채</div>
                <div className="text-[15px] font-semibold tabular-nums text-red-500 dark:text-red-400">{isLoading ? '—' : won(totals.debts)}</div>
              </div>
              <div>
                <div className="text-[12px] text-gray-500 dark:text-gray-400">합계</div>
                <div className="text-[15px] font-semibold tabular-nums text-gray-900 dark:text-white">{isLoading ? '—' : won(totals.net)}</div>
              </div>
            </div>
          </div>
        </div>

        <main className={APP_HORIZONTAL_CONTAINER}>
          {isLoading ? (
            <div className="space-y-2 py-4">
              {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-11 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />)}
            </div>
          ) : groups.length === 0 ? (
            <div className="py-20 text-center text-sm text-gray-400">자산이 없어요</div>
          ) : (
            <>
            {cards.length > 0 && (
              <section className="mt-3 rounded-lg border border-gray-200 dark:border-gray-700" aria-label="카드 결제 예정">
                <div className="flex items-center justify-between px-3 pt-2.5 text-[13px]">
                  <span className="font-medium text-gray-700 dark:text-gray-200">💳 카드 결제 예정</span>
                  <span className={cardDue.left === 0 ? 'font-semibold text-red-500 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'}>
                    {cardDue.left === 0 ? '오늘이 결제일이에요' : `${cardDue.month}월 ${CARD_PAYMENT_DAY}일 · ${cardDue.left}일 남음`}
                  </span>
                </div>
                <ul className="px-3 pb-1.5 pt-1">
                  {cards.map((c) => (
                    <li key={c.asset_name} className="flex items-center gap-2 py-1.5">
                      <span className="min-w-0 flex-1 truncate text-[15px] text-gray-900 dark:text-gray-100">{c.asset_name}</span>
                      <span className="shrink-0 text-[15px] tabular-nums text-red-500 dark:text-red-400">{won(-c.balance)}원</span>
                      <button
                        type="button"
                        onClick={() => setPayCard(c)}
                        className="h-8 shrink-0 rounded-lg bg-gray-900 px-3 text-[12px] font-semibold text-white dark:bg-gray-100 dark:text-gray-900"
                        aria-label={`${c.asset_name} 결제`}
                      >
                        결제
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {groups.map((g) => {
              const share = g.total > 0 && totals.assets > 0 ? Math.round((g.total / totals.assets) * 100) : null;
              return (
                <section key={g.key} className="mt-3">
                  <div className="flex items-center justify-between bg-gray-100/80 dark:bg-gray-800/70 px-2 py-2.5 rounded-t-lg">
                    <span className="text-[15px] text-gray-700 dark:text-gray-200">
                      {g.icon && <span className="mr-1">{g.icon}</span>}
                      {g.name}
                      {share !== null && share >= 1 && <span className="ml-0.5 text-gray-500 dark:text-gray-400">({share}%)</span>}
                      {g.hidden > 0 && <span className="ml-1.5 text-[11px] text-gray-400">숨김 {g.hidden}</span>}
                    </span>
                    <span className={`text-[15px] font-medium tabular-nums ${amountColor(g.total)}`}>{won(g.total)}원</span>
                  </div>
                  <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                    {g.items.map((a) => {
                      const open = openAsset === a.asset_name;
                      const txs = open && openYm ? assetTx[`${a.asset_name}|${openYm}`] : undefined;
                      const atLatest = !openYm || openYm >= currentYm().slice(0, 4);
                      return (
                        <li key={a.asset_name}>
                          <button
                            type="button"
                            onClick={() => toggleAsset(a.asset_name)}
                            className="flex w-full items-center gap-2 px-2 py-3 text-left hover:bg-gray-50 dark:hover:bg-gray-800/50"
                            aria-expanded={open}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[15px] text-gray-900 dark:text-gray-100">
                                {a.asset_name}
                                {excluded.has(a.asset_name) && (
                                  <span className="ml-1.5 rounded bg-gray-200 px-1 py-0.5 align-middle text-[10px] text-gray-500 dark:bg-gray-700 dark:text-gray-300">합계 제외</span>
                                )}
                              </span>
                              {memoByName.has(a.asset_name) && (
                                <span className="block truncate text-[11.5px] text-gray-400">{memoByName.get(a.asset_name)}</span>
                              )}
                            </span>
                            <span className={`shrink-0 text-[15px] tabular-nums ${excluded.has(a.asset_name) ? 'text-gray-400 dark:text-gray-500' : amountColor(a.balance)}`}>{won(a.balance)}원</span>
                          </button>
                          {open && (
                            <div className="mb-1 rounded-lg bg-gray-50 dark:bg-gray-800/60 px-3 py-1.5">
                              {accountByName.has(a.asset_name) && (() => {
                                const acc = accountByName.get(a.asset_name)!;
                                const text = [acc.bank, acc.number].filter(Boolean).join(' ');
                                return (
                                  <div className="mb-1.5 flex items-center gap-2 border-b border-gray-200 pb-1.5 text-[12.5px] dark:border-gray-700">
                                    <span className="min-w-0 flex-1 truncate tabular-nums text-gray-700 dark:text-gray-200">{text}</span>
                                    <button
                                      type="button"
                                      onClick={() => copyAccount(a.asset_name, text)}
                                      className="flex h-7 shrink-0 items-center gap-0.5 rounded-lg px-1.5 text-[11.5px] text-gray-500 dark:text-gray-400"
                                      aria-label={`${a.asset_name} 계좌번호 복사`}
                                    >
                                      <IconCopy size={13} stroke={1.8} aria-hidden="true" />
                                      {copied === a.asset_name ? '복사됨' : '복사'}
                                    </button>
                                  </div>
                                );
                              })()}
                              {/* 연도 이동 + 이 계좌로 거래 등록 */}
                              <div className="relative flex items-center justify-center gap-1 pb-1">
                                <button
                                  type="button"
                                  onClick={() => setEditAsset(a)}
                                  className="absolute left-0 top-0 flex h-8 items-center gap-0.5 rounded-lg border border-gray-300 px-2 text-[12px] font-medium text-gray-700 dark:border-gray-600 dark:text-gray-200"
                                  aria-label={`${a.asset_name} 편집`}
                                >
                                  <IconPencil size={14} stroke={1.8} aria-hidden="true" />
                                  편집
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setAddFor(a.asset_name)}
                                  className="absolute right-0 top-0 flex h-8 items-center gap-0.5 rounded-lg bg-gray-900 px-2 text-[12px] font-semibold text-white dark:bg-gray-100 dark:text-gray-900"
                                  aria-label={`${a.asset_name} 거래 등록`}
                                >
                                  <IconPlus size={14} stroke={2.2} aria-hidden="true" />
                                  등록
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveMonth(a.asset_name, -1)}
                                  disabled={!openYm}
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-600 disabled:opacity-30 dark:text-gray-300"
                                  aria-label="이전 해"
                                >
                                  <IconChevronLeft size={18} stroke={1.8} />
                                </button>
                                <span className="min-w-[132px] text-center text-[13px] font-medium tabular-nums text-gray-800 dark:text-gray-100">
                                  {openYm ? `${openYm}년` : '—'}
                                  {Array.isArray(txs) && <span className="ml-1 font-normal text-gray-400">{txs.length}건</span>}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => moveMonth(a.asset_name, 1)}
                                  disabled={atLatest}
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-600 disabled:opacity-30 dark:text-gray-300"
                                  aria-label="다음 해"
                                >
                                  <IconChevronRight size={18} stroke={1.8} />
                                </button>
                              </div>
                              {txs === 'loading' || txs === undefined ? (
                                <div className="py-2 text-center text-xs text-gray-400">불러오는 중…</div>
                              ) : txs.length === 0 ? (
                                <div className="py-2 text-center text-xs text-gray-400">이 해에는 거래내역이 없어요</div>
                              ) : (
                                  <div>
                                    {(() => {
                                      // 월별로 묶어 구분선 표시 (최신 달이 위)
                                      const months: { ym: string; items: AssetTx[]; net: number }[] = [];
                                      for (const t of txs) {
                                        const ym = kstYmd(t.date).slice(0, 7);
                                        let m = months[months.length - 1];
                                        if (!m || m.ym !== ym) { m = { ym, items: [], net: 0 }; months.push(m); }
                                        const isTransfer = t.transaction_type === '자산이체';
                                        const plus = t.transaction_type === '수입' || (isTransfer && t.asset !== a.asset_name);
                                        m.items.push(t);
                                        m.net += plus ? t.amount : -t.amount;
                                      }
                                      return months;
                                    })().map((m) => (
                                  <section key={m.ym}>
                                    <div className="mt-1.5 flex items-center justify-between border-b border-gray-200 pb-1 pt-1 text-[11.5px] dark:border-gray-700">
                                      <span className="font-semibold text-gray-700 dark:text-gray-200">
                                        {Number(m.ym.slice(5))}월
                                        <span className="ml-1 font-normal text-gray-400">{m.items.length}건</span>
                                      </span>
                                      <span className={`tabular-nums ${amountColor(m.net)}`}>
                                        {m.net > 0 ? '+' : m.net < 0 ? '−' : ''}{won(Math.abs(m.net))}
                                      </span>
                                    </div>
                                  <ul>
                                    {m.items.map((t) => {
                                      const isTransfer = t.transaction_type === '자산이체';
                                      const outgoing = isTransfer ? t.asset === a.asset_name : t.transaction_type === '지출';
                                      const sign = t.transaction_type === '수입' || (isTransfer && !outgoing) ? '+' : '−';
                                      const label = isTransfer
                                        ? `${outgoing ? '→ ' + (t.transfer_asset ?? '') : '← ' + t.asset}${t.memo ? ' · ' + t.memo : ''}`
                                        : t.memo || t.category || '';
                                      const time = kstTimeLabel(t.date);
                                      return (
                                        <li key={t.id}>
                                          <button
                                            type="button"
                                            onClick={() => openEdit(t)}
                                            className="flex w-full items-center gap-2 rounded-md py-1.5 text-left text-[12.5px] hover:bg-gray-100 dark:hover:bg-gray-700/60"
                                            aria-label={`${label} 거래 수정`}
                                          >
                                          <span className="w-[74px] shrink-0 tabular-nums text-gray-400">
                                            {kstYmd(t.date).slice(2).replace(/-/g, '.')}
                                          </span>
                                          <span className="min-w-0 flex-1 truncate text-gray-700 dark:text-gray-300" title={time ?? undefined}>{label}</span>
                                          <span className={`shrink-0 tabular-nums ${sign === '+' ? 'text-blue-600 dark:text-blue-400' : 'text-red-500 dark:text-red-400'}`}>
                                            {sign}{won(t.amount)}
                                          </span>
                                          </button>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                  </section>
                                    ))}
                                  </div>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
            </>
          )}
          {!isLoading && balances.some((a) => excluded.has(a.asset_name)) && (
            <p className="mt-3 text-[11px] text-gray-400">
              &lsquo;합계 제외&rsquo; 계좌는 자산·부채·합계와 그룹 합계에 들어가지 않아요. 계좌를 눌러 편집에서 바꿀 수 있어요.
            </p>
          )}
          {!isLoading && hiddenCount > 0 && (
            <p className="mt-3 text-[11px] text-gray-400">
              숨긴 계좌 {hiddenCount}개는 목록에만 안 보이고 합계에는 들어 있어요.{' '}
              <button type="button" onClick={() => setShowGroups(true)} className="underline underline-offset-2">
                숨긴 계좌 관리
              </button>
            </p>
          )}
          {!isLoading && groups.some((g) => g.key.startsWith('auto-')) && (
            <p className="mt-3 text-[11px] text-gray-400">
              그룹을 정하지 않은 계좌는 이름으로 자동 분류했어요. 오른쪽 위 설정 아이콘에서 그룹을 만들고 순서를 바꿀 수 있어요.
            </p>
          )}
        </main>

      </div>

      <TransactionForm
        isOpen={addFor !== null}
        onClose={() => setAddFor(null)}
        onSubmit={handleAddSubmit}
        defaultAsset={addFor ?? undefined}
      />
      <TransactionForm
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        onSubmit={handleEditSubmit}
        editing={editing}
        onDelete={handleEditDelete}
      />

      {editAsset && userId && (
        <AssetEditSheet
          asset={editAsset}
          mapping={mappings.find((m) => m.asset_name === editAsset.asset_name) ?? null}
          otherNames={balances.map((b) => b.asset_name).filter((n) => n !== editAsset.asset_name)}
          userId={userId}
          onClose={() => setEditAsset(null)}
          onSaved={(name) => {
            // 이름이 바뀌었으면 펼친 계좌도 새 이름으로
            if (openAsset === editAsset.asset_name && name !== editAsset.asset_name) {
              setOpenAsset(name);
              openRef.current = name;
            }
            setAssetTx({});
            invalidateFinance(queryClient);
          }}
        />
      )}

      {payCard && userId && (
        <CardPaymentSheet
          card={payCard}
          balances={balances}
          userId={userId}
          onClose={() => setPayCard(null)}
          onPaid={() => { setAssetTx({}); invalidateFinance(queryClient); }}
        />
      )}

      {userId && (
        <CategoryManager
          isOpen={showGroups}
          onClose={() => setShowGroups(false)}
          userId={userId}
          assetNames={balances.map((b) => b.asset_name)}
          balances={balances}
          onHideZeroChange={setHideZero}
          onUpdate={load}
        />
      )}
    </AuthGuard>
  );
}
