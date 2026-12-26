'use client';

/**
 * Asset 메뉴(Ledger·통계·자산) 데이터 조회 + React Query 캐시 키.
 * 화면을 다시 열면 캐시를 바로 보여 주고(스켈레톤 깜빡임 없음), 오래됐으면 뒤에서 새로 받음.
 * 거래가 바뀌면 invalidateFinance() 로 관련 캐시를 한꺼번에 비움.
 */
import type { QueryClient } from '@tanstack/react-query';
import { getSupabase } from './supabase';
import { kstMonthStartIso, toKst, type LedgerTx } from '../app/ledger/ledgerUtils';

export const FINANCE_KEY = ['finance'] as const;
export const financeKeys = {
  ledgerMonth: (userId: string, year: number, month: number) => [...FINANCE_KEY, 'ledger-month', userId, year, month] as const,
  ledgerYearTotals: (userId: string, year: number) => [...FINANCE_KEY, 'ledger-year', userId, year] as const,
  statsYear: (userId: string, year: number) => [...FINANCE_KEY, 'stats-year', userId, year] as const,
  statsAll: (userId: string) => [...FINANCE_KEY, 'stats-all', userId] as const,
  assets: (userId: string) => [...FINANCE_KEY, 'assets', userId] as const,
  balanceRows: (userId: string) => [...FINANCE_KEY, 'balance-rows', userId] as const,
  periodTx: (userId: string, fromIso: string, toIso: string) => [...FINANCE_KEY, 'period-tx', userId, fromIso, toIso] as const,
  categoryHistory: (userId: string, type: string, category: string) => [...FINANCE_KEY, 'category-history', userId, type, category] as const,
};

/** 거래·자산이 바뀐 뒤 Asset 메뉴 캐시 전부 무효화 (열린 화면은 바로 다시 받음) */
export function invalidateFinance(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: FINANCE_KEY });
}

function client() {
  const s = getSupabase();
  if (!s) throw new Error('Supabase 클라이언트가 없습니다.');
  return s;
}

/** 한 달 거래 (KST) */
export async function fetchLedgerMonth(userId: string, year: number, month: number): Promise<LedgerTx[]> {
  const supabase = client();
  const from = kstMonthStartIso(year, month);
  const to = kstMonthStartIso(year, month + 1);
  const all: LedgerTx[] = [];
  const PAGE = 1000;
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('id, date, asset, category, sub_category, transaction_type, is_transfer, transfer_asset, amount, memo, created_at')
      .eq('user_id', userId)
      .gte('date', from)
      .lt('date', to)
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(off, off + PAGE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as LedgerTx[]));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export interface Totals {
  income: number;
  expense: number;
}

/** 그 해 월별 수입·지출 합계 (KST) */
export async function fetchLedgerYearTotals(userId: string, year: number): Promise<Totals[]> {
  const supabase = client();
  const arr: Totals[] = Array.from({ length: 12 }, () => ({ income: 0, expense: 0 }));
  const PAGE = 1000;
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('date, transaction_type, amount')
      .eq('user_id', userId)
      .in('transaction_type', ['수입', '지출'])
      .gte('date', kstMonthStartIso(year, 1))
      .lt('date', kstMonthStartIso(year + 1, 1))
      .order('date', { ascending: true })
      .range(off, off + PAGE - 1);
    if (error) throw error;
    for (const r of data ?? []) {
      const mi = toKst(r.date).getUTCMonth();
      if (r.transaction_type === '수입') arr[mi].income += Number(r.amount) || 0;
      else arr[mi].expense += Number(r.amount) || 0;
    }
    if (!data || data.length < PAGE) break;
  }
  return arr;
}

export interface StatsRow {
  id: string;
  date: string;
  transaction_type: string;
  category: string | null;
  sub_category: string | null;
  amount: number;
  asset?: string | null;
  memo?: string | null;
}

/** 통계용 — 그 해 수입·지출 원본 행 (year 가 null 이면 전체 기간) */
export async function fetchStatsYear(userId: string, year: number | null): Promise<StatsRow[]> {
  const supabase = client();
  const all: StatsRow[] = [];
  const PAGE = 1000;
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('id, date, transaction_type, category, sub_category, amount, asset, memo')
      .eq('user_id', userId)
      .in('transaction_type', ['수입', '지출'])
      .gte('date', year === null ? '1900-01-01T00:00:00+09:00' : kstMonthStartIso(year, 1))
      .lt('date', year === null ? '2999-01-01T00:00:00+09:00' : kstMonthStartIso(year + 1, 1))
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(off, off + PAGE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as StatsRow[]));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export interface AssetsData {
  balances: { asset_name: string; balance: number; is_debt: boolean }[];
  categories: { id: string; name: string; type: 'asset' | 'debt'; sort_order: number }[];
  mappings: { asset_name: string; category_id: string | null; is_hidden?: boolean | null; sort_order?: number | null; memo?: string | null; include_in_total?: boolean | null; product_name?: string | null; bank_name?: string | null; account_number?: string | null }[];
}

/** 자산 화면 — 잔액·자산 그룹·매핑 */
export async function fetchAssets(userId: string): Promise<AssetsData> {
  const supabase = client();
  const [balRes, catRes, mapRes] = await Promise.all([
    supabase.rpc('get_asset_balances', { p_user_id: userId }),
    supabase.from('asset_categories').select('id, name, type, sort_order').eq('user_id', userId).order('sort_order'),
    supabase.from('asset_category_mappings').select('asset_name, category_id, is_hidden, sort_order, memo, include_in_total, product_name, bank_name, account_number').eq('user_id', userId),
  ]);
  if (balRes.error) throw balRes.error;
  return {
    balances: ((balRes.data ?? []) as AssetsData['balances']).map((b) => ({ ...b, balance: Number(b.balance) || 0 })),
    categories: (catRes.data ?? []) as AssetsData['categories'],
    mappings: (mapRes.data ?? []) as AssetsData['mappings'],
  };
}

export interface PeriodTxRow {
  id: string;
  date: string;
  transaction_type: string;
  category: string | null;
  sub_category: string | null;
  amount: number;
  asset: string | null;
  transfer_asset: string | null;
  memo: string | null;
}

/** 통계(자산·부채 추이)용 — 한 기간(from 이상 to 미만)의 모든 거래 내역. 수입·지출·자산이체·잔액수정 모두 */
export async function fetchPeriodTransactions(userId: string, fromIso: string, toIso: string): Promise<PeriodTxRow[]> {
  const supabase = client();
  const all: PeriodTxRow[] = [];
  const PAGE = 1000;
  for (let off = 0; off < 20000; off += PAGE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('id, date, transaction_type, category, sub_category, amount, asset, transfer_asset, memo')
      .eq('user_id', userId)
      .gte('date', fromIso)
      .lt('date', toIso)
      .order('date', { ascending: false })
      .order('id', { ascending: false })
      .range(off, off + PAGE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as PeriodTxRow[]));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export interface BalanceRow {
  date: string;
  transaction_type: string;
  amount: number;
  asset: string | null;
  transfer_asset: string | null;
}

/** 통계(자산·부채)용 — 전체 거래의 날짜·유형·금액·계좌만. 화면에서 원하는 시점까지 더해 그때 잔액을 구함 */
export async function fetchBalanceRows(userId: string): Promise<BalanceRow[]> {
  const supabase = client();
  const all: BalanceRow[] = [];
  const PAGE = 1000;
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('date, transaction_type, amount, asset, transfer_asset')
      .eq('user_id', userId)
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(off, off + PAGE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as BalanceRow[]));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export interface CategoryHistoryRow {
  date: string;
  amount: number;
  sub_category: string | null;
}

/** 통계 — 한 분류의 전체 기간 거래 (세부 분류별 월별·연도별 그래프용). category 가 null 이면 분류 없는 거래 */
export async function fetchCategoryHistory(
  userId: string,
  type: '수입' | '지출',
  category: string | null
): Promise<CategoryHistoryRow[]> {
  const supabase = client();
  const all: CategoryHistoryRow[] = [];
  const PAGE = 1000;
  for (let off = 0; ; off += PAGE) {
    let q = supabase
      .from('transactions')
      .select('date, amount, sub_category')
      .eq('user_id', userId)
      .eq('transaction_type', type);
    q = category === null ? q.is('category', null) : q.eq('category', category);
    const { data, error } = await q
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(off, off + PAGE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as CategoryHistoryRow[]));
    if (!data || data.length < PAGE) break;
  }
  return all;
}
