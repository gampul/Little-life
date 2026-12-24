/**
 * AI 채팅·리포트용 가계부·자산 집계 (서버 전용)
 *
 * 통계·자산 화면과 같은 기준으로 서버에서 계산해 모델에는 결과만 넘긴다 (모델이 직접 더하지 않도록).
 *  - 수입·지출: transaction_type 이 '수입'/'지출' 인 거래. '자산이체' 는 수입·지출에서 제외
 *  - 계좌 잔액: 수입 − 지출 − 이체 출금 + 이체 입금. 잔액이 0보다 크면 자산, 작으면 부채
 *  - 날짜는 모두 한국 시간(KST) 기준
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { excludedFromTotal, makeGroupResolver, type AssetCategory, type AssetMapping } from '../app/assets/assetGroups';
import { addDays, kstDate } from './aiInsights';

const PAGE = 1000;
const MAX_ROWS = 20000;

/** KST 날짜(YYYY-MM-DD)의 시작 시각 */
const dayStartIso = (date: string) => `${date}T00:00:00+09:00`;
const kstYmd = (iso: string) => kstDate(new Date(iso));
const ymOf = (date: string) => date.slice(0, 7);

interface FlowRow {
  date: string;
  transaction_type: string;
  category: string | null;
  sub_category: string | null;
  amount: number;
  asset: string | null;
  transfer_asset: string | null;
  memo: string | null;
}

const catName = (r: { category: string | null }) => (r.category || '').trim() || '미분류';
const subName = (r: { sub_category: string | null }) => (r.sub_category || '').trim() || '기타';

/** 기간(끝 날짜 포함)의 거래를 모두 읽음 */
async function fetchRange(
  supabase: SupabaseClient,
  userId: string,
  from: string | null,
  to: string | null,
  columns: string,
  filter?: (q: any) => any
): Promise<any[]> {
  const all: any[] = [];
  for (let off = 0; off < MAX_ROWS; off += PAGE) {
    let q = supabase.from('transactions').select(columns).eq('user_id', userId);
    if (from) q = q.gte('date', dayStartIso(from));
    if (to) q = q.lt('date', dayStartIso(addDays(to, 1)));
    if (filter) q = filter(q);
    const { data, error } = await q.order('date', { ascending: true }).order('id', { ascending: true }).range(off, off + PAGE - 1);
    if (error) throw new Error(error.message);
    all.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

// ============================================
// 수입·지출 요약
// ============================================
export interface CategoryTotal {
  category: string;
  total: number;
  count: number;
  /** 전체에서 차지하는 비율(%) */
  share: number;
  /** 직전 같은 길이 기간의 합계 */
  prevTotal: number;
  subs: { name: string; total: number; count: number }[];
}

export interface FlowSummary {
  from: string;
  to: string;
  days: number;
  prevFrom: string;
  prevTo: string;
  income: number;
  expense: number;
  net: number;
  prevIncome: number;
  prevExpense: number;
  incomeCount: number;
  expenseCount: number;
  expenseByCategory: CategoryTotal[];
  incomeByCategory: CategoryTotal[];
  /** 금액이 큰 지출 (최대 8건) */
  topExpenses: { date: string; amount: number; category: string; memo: string; asset: string }[];
}

function groupCategories(rows: FlowRow[], prev: FlowRow[]): CategoryTotal[] {
  const map = new Map<string, { total: number; count: number; subs: Map<string, { total: number; count: number }> }>();
  for (const r of rows) {
    const key = catName(r);
    const c = map.get(key) ?? { total: 0, count: 0, subs: new Map() };
    const amt = Number(r.amount) || 0;
    c.total += amt;
    c.count += 1;
    const s = c.subs.get(subName(r)) ?? { total: 0, count: 0 };
    s.total += amt;
    s.count += 1;
    c.subs.set(subName(r), s);
    map.set(key, c);
  }
  const prevMap = new Map<string, number>();
  for (const r of prev) prevMap.set(catName(r), (prevMap.get(catName(r)) ?? 0) + (Number(r.amount) || 0));
  const sum = [...map.values()].reduce((a, c) => a + c.total, 0);
  const list: CategoryTotal[] = [...map.entries()].map(([category, c]) => ({
    category,
    total: c.total,
    count: c.count,
    share: sum > 0 ? Math.round((c.total / sum) * 1000) / 10 : 0,
    prevTotal: prevMap.get(category) ?? 0,
    subs: [...c.subs.entries()].map(([name, s]) => ({ name, ...s })).sort((a, b) => b.total - a.total),
  }));
  // 이번 기간에는 없지만 직전 기간에 있던 분류도 비교할 수 있게 남김
  for (const [category, prevTotal] of prevMap) {
    if (!map.has(category)) list.push({ category, total: 0, count: 0, share: 0, prevTotal, subs: [] });
  }
  return list.sort((a, b) => b.total - a.total || b.prevTotal - a.prevTotal);
}

export async function getFlowSummary(supabase: SupabaseClient, userId: string, from: string, to: string): Promise<FlowSummary> {
  const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1);
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  const cols = 'date, transaction_type, category, sub_category, amount, asset, transfer_asset, memo';
  const rows = (await fetchRange(supabase, userId, prevFrom, to, cols, (q) => q.in('transaction_type', ['수입', '지출']))) as FlowRow[];
  const fromIso = Date.parse(dayStartIso(from));
  const cur = rows.filter((r) => Date.parse(r.date) >= fromIso);
  const prev = rows.filter((r) => Date.parse(r.date) < fromIso);
  const pick = (list: FlowRow[], type: string) => list.filter((r) => r.transaction_type === type);
  const total = (list: FlowRow[]) => list.reduce((a, r) => a + (Number(r.amount) || 0), 0);

  const exp = pick(cur, '지출');
  const inc = pick(cur, '수입');
  const income = total(inc);
  const expense = total(exp);
  return {
    from,
    to,
    days,
    prevFrom,
    prevTo,
    income,
    expense,
    net: income - expense,
    prevIncome: total(pick(prev, '수입')),
    prevExpense: total(pick(prev, '지출')),
    incomeCount: inc.length,
    expenseCount: exp.length,
    expenseByCategory: groupCategories(exp, pick(prev, '지출')),
    incomeByCategory: groupCategories(inc, pick(prev, '수입')),
    topExpenses: [...exp]
      .sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))
      .slice(0, 8)
      .map((r) => ({
        date: kstYmd(r.date),
        amount: Number(r.amount) || 0,
        category: catName(r),
        memo: (r.memo || '').trim().slice(0, 60),
        asset: r.asset || '',
      })),
  };
}

// ============================================
// 월별 추이 (분류·세부 분류로 좁힐 수 있음)
// ============================================
export interface MonthlyTrend {
  type: '수입' | '지출';
  category: string | null;
  subCategory: string | null;
  months: { month: string; total: number; count: number }[];
  total: number;
  /** 값이 있는 달의 평균 */
  average: number;
}

export async function getMonthlyTrend(
  supabase: SupabaseClient,
  userId: string,
  opts: { type: '수입' | '지출'; category?: string | null; subCategory?: string | null; months: number }
): Promise<MonthlyTrend> {
  const today = kstDate();
  const n = Math.max(1, Math.min(60, Math.round(opts.months)));
  const [y, m] = today.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 - (n - 1), 1));
  const from = `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const rows = (await fetchRange(supabase, userId, from, today, 'date, category, sub_category, amount', (q) => {
    let x = q.eq('transaction_type', opts.type);
    if (opts.category) x = x.ilike('category', `%${opts.category.replace(/[%_,]/g, ' ').trim()}%`);
    if (opts.subCategory) x = x.ilike('sub_category', `%${opts.subCategory.replace(/[%_,]/g, ' ').trim()}%`);
    return x;
  })) as FlowRow[];
  const map = new Map<string, { total: number; count: number }>();
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1));
    map.set(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`, { total: 0, count: 0 });
  }
  for (const r of rows) {
    const k = ymOf(kstYmd(r.date));
    const c = map.get(k);
    if (!c) continue;
    c.total += Number(r.amount) || 0;
    c.count += 1;
  }
  const months = [...map.entries()].map(([month, c]) => ({ month, ...c }));
  const total = months.reduce((a, c) => a + c.total, 0);
  const filled = months.filter((c) => c.count > 0).length;
  return {
    type: opts.type,
    category: opts.category || null,
    subCategory: opts.subCategory || null,
    months,
    total,
    average: filled ? Math.round(total / filled) : 0,
  };
}

// ============================================
// 거래 검색
// ============================================
export interface TxHit {
  date: string;
  type: string;
  amount: number;
  category: string;
  sub_category: string | null;
  asset: string;
  transfer_asset: string | null;
  memo: string;
}

export async function searchTransactions(
  supabase: SupabaseClient,
  userId: string,
  opts: {
    from?: string | null;
    to?: string | null;
    keyword?: string;
    category?: string;
    asset?: string;
    type?: '수입' | '지출' | '자산이체';
    minAmount?: number;
    sort?: 'recent' | 'amount';
    limit: number;
  }
): Promise<{ matched: number; total: number; shown: TxHit[] }> {
  const clean = (v: string) => v.replace(/[%_,()]/g, ' ').trim();
  const rows = (await fetchRange(
    supabase,
    userId,
    opts.from ?? null,
    opts.to ?? null,
    'date, transaction_type, category, sub_category, amount, asset, transfer_asset, memo',
    (q) => {
      let x = q;
      if (opts.type) x = x.eq('transaction_type', opts.type);
      else x = x.in('transaction_type', ['수입', '지출']);
      if (opts.category) x = x.ilike('category', `%${clean(opts.category)}%`);
      if (opts.asset) x = x.ilike('asset', `%${clean(opts.asset)}%`);
      if (opts.minAmount && opts.minAmount > 0) x = x.gte('amount', Math.round(opts.minAmount));
      if (opts.keyword) {
        const k = clean(opts.keyword);
        if (k) x = x.or(`memo.ilike.%${k}%,sub_category.ilike.%${k}%,category.ilike.%${k}%`);
      }
      return x;
    }
  )) as FlowRow[];
  const sorted = [...rows].sort((a, b) =>
    opts.sort === 'amount' ? (Number(b.amount) || 0) - (Number(a.amount) || 0) : Date.parse(b.date) - Date.parse(a.date)
  );
  return {
    matched: rows.length,
    total: rows.reduce((a, r) => a + (Number(r.amount) || 0), 0),
    shown: sorted.slice(0, opts.limit).map((r) => ({
      date: kstYmd(r.date),
      type: r.transaction_type,
      amount: Number(r.amount) || 0,
      category: catName(r),
      sub_category: (r.sub_category || '').trim() || null,
      asset: r.asset || '',
      transfer_asset: r.transfer_asset || null,
      memo: (r.memo || '').trim().slice(0, 200),
    })),
  };
}

// ============================================
// 자산·부채·순자산
// ============================================
interface BalRow {
  date: string;
  transaction_type: string;
  amount: number;
  asset: string | null;
  transfer_asset: string | null;
}

export interface BalancePoint {
  /** 이 날짜가 끝날 때까지의 잔액 */
  date: string;
  assets: number;
  debts: number;
  netWorth: number;
}

export interface AssetGroup {
  name: string;
  total: number;
  share: number;
  accounts: { name: string; amount: number }[];
}

export interface AssetSnapshot extends BalancePoint {
  assetGroups: AssetGroup[];
  debtGroups: AssetGroup[];
}

export interface BalanceBook {
  /** 그 날짜가 끝난 시점의 합계 */
  at: (date: string) => BalancePoint;
  /** 그 날짜가 끝난 시점의 그룹·계좌별 내역 */
  snapshot: (date: string) => AssetSnapshot;
  firstDate: string | null;
}

/** 전체 거래를 한 번 읽어 원하는 날짜의 잔액을 계산하는 도구 */
export async function loadBalanceBook(supabase: SupabaseClient, userId: string): Promise<BalanceBook> {
  const [rows, catRes, mapRes] = await Promise.all([
    fetchRange(supabase, userId, null, null, 'date, transaction_type, amount, asset, transfer_asset') as Promise<BalRow[]>,
    supabase.from('asset_categories').select('id, name, type, sort_order').eq('user_id', userId).order('sort_order'),
    supabase.from('asset_category_mappings').select('asset_name, category_id, include_in_total').eq('user_id', userId),
  ]);
  const timed = rows.map((r) => ({ ms: Date.parse(r.date), r }));
  const { groupOf } = makeGroupResolver((catRes.data ?? []) as AssetCategory[], (mapRes.data ?? []) as AssetMapping[]);
  // 합계에서 뺀 계좌는 순자산·자산 구성에서도 뺌 (자산 화면과 같은 기준)
  const excluded = excludedFromTotal((mapRes.data ?? []) as AssetMapping[]);

  const balancesAt = (date: string): Map<string, number> => {
    const until = Date.parse(dayStartIso(addDays(date, 1)));
    const map = new Map<string, number>();
    const add = (name: string | null, v: number) => {
      if (!name) return;
      map.set(name, (map.get(name) ?? 0) + v);
    };
    for (const { ms, r } of timed) {
      if (ms >= until) break; // 날짜순
      const amt = Number(r.amount) || 0;
      if (r.transaction_type === '수입') add(r.asset, amt);
      else if (r.transaction_type === '지출') add(r.asset, -amt);
      else if (r.transaction_type === '자산이체') {
        add(r.asset, -amt);
        add(r.transfer_asset, amt);
      }
    }
    for (const name of excluded) map.delete(name);
    return map;
  };
  const totals = (date: string, bal: Map<string, number>): BalancePoint => {
    let assets = 0;
    let debts = 0;
    for (const v of bal.values()) {
      if (v > 0) assets += v;
      else if (v < 0) debts += -v;
    }
    return { date, assets, debts, netWorth: assets - debts };
  };
  const groups = (bal: Map<string, number>, side: 'asset' | 'debt'): AssetGroup[] => {
    const map = new Map<string, AssetGroup>();
    for (const [name, balance] of bal) {
      if (side === 'asset' ? balance <= 0 : balance >= 0) continue;
      const g0 = groupOf(name);
      const g = map.get(g0.key) ?? { name: g0.name, total: 0, share: 0, accounts: [] };
      g.total += Math.abs(balance);
      g.accounts.push({ name, amount: Math.abs(balance) });
      map.set(g0.key, g);
    }
    const list = [...map.values()].sort((a, b) => b.total - a.total);
    const sum = list.reduce((a, g) => a + g.total, 0);
    for (const g of list) {
      g.share = sum > 0 ? Math.round((g.total / sum) * 1000) / 10 : 0;
      g.accounts.sort((a, b) => b.amount - a.amount);
    }
    return list;
  };

  return {
    firstDate: rows.length ? kstYmd(rows[0].date) : null,
    at: (date) => totals(date, balancesAt(date)),
    snapshot: (date) => {
      const bal = balancesAt(date);
      return { ...totals(date, bal), assetGroups: groups(bal, 'asset'), debtGroups: groups(bal, 'debt') };
    },
  };
}

/** 그 달의 마지막 날 (YYYY-MM → YYYY-MM-DD) */
export const monthEnd = (ym: string): string => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

/** 최근 n개월의 월말 순자산 (이번 달은 오늘까지) */
export function netWorthTrend(book: BalanceBook, months: number): BalancePoint[] {
  const today = kstDate();
  const n = Math.max(1, Math.min(60, Math.round(months)));
  const [y, m] = today.split('-').map(Number);
  const out: BalancePoint[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const end = monthEnd(ym);
    const date = end > today ? today : end;
    if (book.firstDate && date < book.firstDate) continue;
    out.push(book.at(date));
  }
  return out;
}

// ============================================
// 리포트용 재정 요약
// ============================================
export interface FinanceInsight {
  flow: FlowSummary;
  now: AssetSnapshot;
  /** 기간 시작 전날의 합계 (기간 동안의 변화를 보기 위해) */
  before: BalancePoint;
  /** 이번 달 1일 ~ 오늘 */
  monthToDate: { from: string; to: string; income: number; expense: number } | null;
}

export async function collectFinanceInsight(supabase: SupabaseClient, userId: string, from: string, to: string): Promise<FinanceInsight> {
  const today = kstDate();
  const monthStart = `${today.slice(0, 7)}-01`;
  const [flow, book, mtdRows] = await Promise.all([
    getFlowSummary(supabase, userId, from, to),
    loadBalanceBook(supabase, userId),
    fetchRange(supabase, userId, monthStart, today, 'transaction_type, amount', (q) => q.in('transaction_type', ['수입', '지출'])),
  ]);
  let income = 0;
  let expense = 0;
  for (const r of mtdRows as { transaction_type: string; amount: number }[]) {
    if (r.transaction_type === '수입') income += Number(r.amount) || 0;
    else expense += Number(r.amount) || 0;
  }
  return {
    flow,
    now: book.snapshot(to),
    before: book.at(addDays(from, -1)),
    monthToDate: { from: monthStart, to: today, income, expense },
  };
}

const won = (n: number) => `${new Intl.NumberFormat('ko-KR').format(Math.round(n))}원`;
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${new Intl.NumberFormat('ko-KR').format(Math.abs(Math.round(n)))}원`;
export const wonText = won;
export const signedWonText = signed;

/** 모델에 넘길 재정 요약 (사실만) */
export function buildFinanceContext(f: FinanceInsight): string {
  const lines: string[] = [];
  const { flow } = f;
  lines.push(`\n## 가계부 (${flow.from} ~ ${flow.to}, ${flow.days}일 / 비교: 직전 ${flow.days}일 ${flow.prevFrom} ~ ${flow.prevTo})`);
  if (flow.incomeCount + flow.expenseCount === 0) lines.push('- 기간 내 거래 기록 없음');
  else {
    lines.push(`- 수입 ${won(flow.income)} (${flow.incomeCount}건, 직전 ${won(flow.prevIncome)}) / 지출 ${won(flow.expense)} (${flow.expenseCount}건, 직전 ${won(flow.prevExpense)}) / 수입−지출 ${signed(flow.net)}`);
    lines.push('- 지출 분류 (합계 · 비율 · 건수 · 직전 기간):');
    for (const c of flow.expenseByCategory.slice(0, 10)) {
      const subs = c.subs.length > 1 ? ` — ${c.subs.slice(0, 4).map((s) => `${s.name} ${won(s.total)}`).join(', ')}` : '';
      lines.push(`  - ${c.category}: ${won(c.total)} · ${c.share}% · ${c.count}건 · 직전 ${won(c.prevTotal)}${subs}`);
    }
    if (flow.incomeByCategory.length) {
      lines.push('- 수입 분류: ' + flow.incomeByCategory.filter((c) => c.total > 0).slice(0, 6).map((c) => `${c.category} ${won(c.total)}(${c.count}건)`).join(', '));
    }
    if (flow.topExpenses.length) {
      lines.push('- 큰 지출: ' + flow.topExpenses.slice(0, 5).map((t) => `${t.date.slice(5)} ${won(t.amount)} ${t.category}${t.memo ? ` "${t.memo}"` : ''}`).join(' / '));
    }
  }
  if (f.monthToDate) {
    lines.push(`- 이번 달(${f.monthToDate.from} ~ ${f.monthToDate.to}) 누계: 수입 ${won(f.monthToDate.income)}, 지출 ${won(f.monthToDate.expense)}`);
  }

  lines.push(`\n## 자산 (${f.now.date} 기준)`);
  lines.push(`- 자산 ${won(f.now.assets)} / 부채 ${won(f.now.debts)} / 순자산 ${won(f.now.netWorth)}`);
  lines.push(`- 기간 동안 순자산 변화 ${signed(f.now.netWorth - f.before.netWorth)} (${f.before.date} 순자산 ${won(f.before.netWorth)})`);
  if (f.now.assetGroups.length) lines.push('- 자산 구성: ' + f.now.assetGroups.slice(0, 8).map((g) => `${g.name} ${won(g.total)}(${g.share}%)`).join(', '));
  if (f.now.debtGroups.length) lines.push('- 부채 구성: ' + f.now.debtGroups.slice(0, 6).map((g) => `${g.name} ${won(g.total)}(${g.share}%)`).join(', '));
  return lines.join('\n');
}
