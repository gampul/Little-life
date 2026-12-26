'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchAssets, fetchBalanceRows, fetchCategoryHistory, fetchStatsYear, financeKeys, invalidateFinance, type BalanceRow } from '../../lib/financeQueries';
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, LabelList, Line, Pie, PieChart, ReferenceArea, ResponsiveContainer, XAxis, YAxis, type PieLabelRenderProps } from 'recharts';
import { IconChevronDown, IconChevronLeft, IconChevronRight, IconTags } from '@tabler/icons-react';
import { AuthGuard } from '../components/AuthGuard';
import { useAuth } from '../components/AuthProvider';
import { APP_HORIZONTAL_CONTAINER } from '../components/container';
import { categoryIcon, kstMonthStartIso, kstYmd, toKst, won } from '../ledger/ledgerUtils';
import { TransactionForm, type EditableTransaction, type TransactionData } from '../ledger/components/TransactionForm';
import { CategoryRenameSheet } from '../ledger/components/CategoryRenameSheet';
import { getSupabase } from '../../lib/supabase';
import { excludedFromTotal, makeGroupResolver, type AssetCategory, type AssetMapping } from '../assets/assetGroups';
import { AssetTrend, type NamePieSlice } from './AssetTrend';

/** 보는 단위: 한 달 / 한 해 / 전체 누적(첫 기록 ~ 지금) */
type Mode = 'month' | 'year' | 'all';
const MODE_LABEL: Record<Mode, string> = { month: '월간', year: '연간', all: '전체 누적' };
type Kind = 'expense' | 'income';
/** 탭: 수입·지출(기간 동안의 합계) + 자산·부채(기간 말 잔액) */
type View = Kind | 'asset' | 'debt';
const VIEWS: { key: View; label: string }[] = [
  { key: 'income', label: '수입' },
  { key: 'expense', label: '지출' },
  { key: 'asset', label: '자산' },
  { key: 'debt', label: '부채' },
];

interface Row {
  id: string;
  date: string;
  transaction_type: string;
  category: string | null;
  sub_category: string | null;
  amount: number;
  asset?: string | null;
  memo?: string | null;
}

interface Tx {
  year: number; // KST
  month: number; // 1-12 (KST)
  kind: Kind;
  category: string;
  sub: string;
  amount: number;
  date: string;
  label: string;
  /** 눌러서 수정할 때 쓰는 원본 */
  raw: Row;
}

interface CatStat {
  name: string;
  total: number;
  count: number;
  subs: { name: string; total: number; count: number; items: Tx[] }[];
}

/**
 * 원형 그래프·분류 색 — 수입·자산은 차가운 색 가족, 지출·부채는 따뜻한 색 가족.
 * 진한 칸의 배지 글자는 흰색.
 */
type Tone = 'blue' | 'red';
// 지출·부채 = 따뜻한 색 가족, 수입·자산 = 차가운 색 가족.
// 한 색조의 명암만으로는 구분이 안 돼서, 가족 안에서 색조가 다른 차분한 색을 진한·옅은 색이 번갈아 오도록 배치
const TONE_STOPS: Record<Tone, string[]> = {
  red: ['#c8553d', '#e6b04a', '#9c4f78', '#f0a58f', '#8c5a3c', '#e8cf8e', '#c07a9e', '#f4c6a6'],
  blue: ['#2f5d8c', '#5fb3b3', '#6c6fb5', '#8ec3e6', '#3e7f6e', '#a9b8d9', '#4a8db7', '#b7ddd3'],
};
const hexRgb = (h: string) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
/** i번째 항목 색. 8개를 넘으면 한 바퀴마다 조금씩 옅게 해서 같은 색이 겹치지 않게 함 */
function toneColor(tone: Tone, i: number, _n: number): string {
  const stops = TONE_STOPS[tone];
  const round = Math.floor(i / stops.length);
  const mix = Math.min(round * 0.35, 0.7); // 흰색과 섞는 비율
  const rgb = hexRgb(stops[i % stops.length]).map((v) => Math.round(v + (255 - v) * mix));
  return `rgb(${rgb.join(',')})`;
}
/** 배경색이 진하면 흰 글자 */
function onTone(color: string): string {
  const [r, g, b] = (color.match(/\d+/g) || []).map(Number);
  return 0.299 * r + 0.587 * g + 0.114 * b < 150 ? '#ffffff' : '#111827';
}

function toTx(r: Row): Tx | null {
  const kind: Kind | null = r.transaction_type === '지출' ? 'expense' : r.transaction_type === '수입' ? 'income' : null;
  if (!kind) return null; // 자산이체 제외
  return {
    year: toKst(r.date).getUTCFullYear(),
    month: toKst(r.date).getUTCMonth() + 1,
    kind,
    category: (r.category || '미분류').trim(),
    sub: (r.sub_category || '').trim(),
    amount: Number(r.amount) || 0,
    date: r.date,
    label: (r.memo || '').trim() || (r.asset || '').trim() || '-',
    raw: r,
  };
}

function groupByCategory(list: Tx[]): CatStat[] {
  const map = new Map<string, { total: number; count: number; subs: Map<string, { total: number; count: number; items: Tx[] }> }>();
  for (const t of list) {
    let c = map.get(t.category);
    if (!c) { c = { total: 0, count: 0, subs: new Map() }; map.set(t.category, c); }
    c.total += t.amount;
    c.count += 1;
    const key = t.sub || '기타';
    const s = c.subs.get(key) ?? { total: 0, count: 0, items: [] };
    s.total += t.amount;
    s.count += 1;
    s.items.push(t);
    c.subs.set(key, s);
  }
  return [...map.entries()]
    .map(([name, c]) => ({
      name,
      total: c.total,
      count: c.count,
      subs: [...c.subs.entries()]
        .map(([n, s]) => ({ name: n, ...s, items: [...s.items].sort((a, b) => (a.date < b.date ? 1 : -1)) }))
        .sort((a, b) => b.total - a.total),
    }))
    .sort((a, b) => b.total - a.total);
}

/** 자산·부채 탭의 한 그룹 (계좌 묶음) */
interface BalGroup {
  name: string;
  icon: string;
  total: number;
  items: { name: string; amount: number }[];
}

/** until(ISO) 이전 거래만 더한 계좌별 잔액 — 수입 − 지출 − 이체 출금 + 이체 입금 (자산 화면과 같은 계산) */
function balancesAt(rows: { ms: number; r: BalanceRow }[], untilIso: string, excluded?: Set<string>): Map<string, number> {
  const until = new Date(untilIso).getTime();
  const map = new Map<string, number>();
  const add = (name: string | null, v: number) => {
    if (!name) return;
    map.set(name, (map.get(name) ?? 0) + v);
  };
  for (const { ms, r } of rows) {
    if (ms >= until) break; // 날짜순 정렬
    const amt = Number(r.amount) || 0;
    if (r.transaction_type === '수입') add(r.asset, amt);
    else if (r.transaction_type === '지출') add(r.asset, -amt);
    else if (r.transaction_type === '자산이체') { add(r.asset, -amt); add(r.transfer_asset, amt); }
  }
  // 합계에서 뺀 계좌는 자산·부채 통계에서도 뺌 (자산 화면과 같은 기준)
  if (excluded) for (const name of excluded) map.delete(name);
  return map;
}

/** 잔액이 양수인 계좌 = 자산, 음수인 계좌 = 부채 (자산 화면 상단 합계와 같은 기준). 그룹은 자산 화면과 같은 규칙 */
function groupBalances(
  bal: Map<string, number>,
  side: 'asset' | 'debt',
  categories: AssetCategory[],
  mappings: AssetMapping[]
): BalGroup[] {
  const { groupOf } = makeGroupResolver(categories, mappings);
  const groups = new Map<string, BalGroup>();
  for (const [name, balance] of bal) {
    if (side === 'asset' ? balance <= 0 : balance >= 0) continue;
    const r = groupOf(name);
    const key = r.key;
    const g = groups.get(key) ?? { name: r.name, icon: r.icon, total: 0, items: [] };
    const amount = Math.abs(balance);
    g.total += amount;
    g.items.push({ name, amount });
    groups.set(key, g);
  }
  const list = [...groups.values()];
  list.forEach((g) => g.items.sort((a, b) => b.amount - a.amount));
  return list.sort((a, b) => b.total - a.total);
}

const sumPositive = (bal: Map<string, number>) => { let t = 0; for (const v of bal.values()) if (v > 0) t += v; return t; };
const sumNegative = (bal: Map<string, number>) => { let t = 0; for (const v of bal.values()) if (v < 0) t -= v; return t; };

/** 그래프 위 숫자용 짧은 금액 — 1.25억 / 12.5억 / 345만 / 9,600 */
function shortWon(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e8) return `${(v / 1e8).toFixed(a >= 1e10 ? 0 : a >= 1e9 ? 1 : 2)}억`;
  if (a >= 1e4) return `${Math.round(v / 1e4).toLocaleString('ko-KR')}만`;
  return Math.round(v).toLocaleString('ko-KR');
}

/**
 * 월별 추이 그래프의 네 계열 — 크림색 바탕에 맞춘 차분한 색
 * 막대는 흐린 청회색·테라코타, 선은 먹색(자산, 글자색을 따라 다크 모드에서는 밝게)·황동색(부채, 점선)
 */
const SERIES: { key: 'income' | 'expense' | 'asset' | 'debt'; label: string; color: string; line: boolean; dash?: string }[] = [
  { key: 'income', label: '수입', color: '#8fa6bd', line: false },
  { key: 'expense', label: '지출', color: '#d9a08f', line: false },
  { key: 'asset', label: '자산', color: 'currentColor', line: true },
  { key: 'debt', label: '부채', color: '#b08d57', line: true, dash: '4 3' },
];

const RAD = Math.PI / 180;
const OUTER_R = 88;
const LABEL_MIN_PCT = 0.025; // 2.5% 미만 조각은 라벨 생략
const LABEL_GAP = 32; // 라벨 사이 최소 세로 간격(px)

interface LabelPos {
  /** 조각 바깥 끝 (중심 기준) */
  ex: number; ey: number;
  /** 라벨 위치 (중심 기준) */
  lx: number; ly: number;
  right: boolean;
  name: string;
  pct: number;
}

/**
 * 조각 라벨 위치 계산 — 좌우로 나눠 세로로 겹치지 않게 밀어냄.
 * 그래프는 12시에서 시계 방향 (startAngle 90 → endAngle -270).
 */
function layoutLabels(items: { name: string; value: number }[], total: number, halfH: number): Map<number, LabelPos> {
  const out = new Map<number, LabelPos>();
  if (total <= 0) return out;
  const left: { i: number; pos: LabelPos }[] = [];
  const right: { i: number; pos: LabelPos }[] = [];
  let cum = 0;
  items.forEach((it, i) => {
    const frac = it.value / total;
    const mid = 90 - 360 * (cum + frac / 2);
    cum += frac;
    if (frac < LABEL_MIN_PCT) return;
    const cos = Math.cos(-mid * RAD);
    const sin = Math.sin(-mid * RAD);
    const isRight = cos >= 0;
    const pos: LabelPos = {
      ex: OUTER_R * cos, ey: OUTER_R * sin,
      lx: (OUTER_R + 22) * cos + (isRight ? 10 : -10), ly: (OUTER_R + 22) * sin,
      right: isRight, name: it.name, pct: frac,
    };
    (isRight ? right : left).push({ i, pos });
  });
  for (const side of [left, right]) {
    side.sort((a, b) => a.pos.ly - b.pos.ly);
    // 위에서 아래로 간격 확보
    for (let k = 1; k < side.length; k++) {
      const prev = side[k - 1].pos.ly;
      if (side[k].pos.ly < prev + LABEL_GAP) side[k].pos.ly = prev + LABEL_GAP;
    }
    // 아래로 넘치면 위로 되밀기
    const limit = halfH - 16;
    for (let k = side.length - 1; k >= 0; k--) {
      const maxY = k === side.length - 1 ? limit : side[k + 1].pos.ly - LABEL_GAP;
      if (side[k].pos.ly > maxY) side[k].pos.ly = maxY;
    }
    for (const { i, pos } of side) {
      // 세로로 밀린 만큼 가로도 바깥으로 살짝
      const r = Math.sqrt(pos.ex * pos.ex + pos.ey * pos.ey);
      if (Math.abs(pos.ly) > r) pos.lx = (pos.right ? 1 : -1) * Math.max(Math.abs(pos.lx), OUTER_R * 0.6);
      out.set(i, pos);
    }
  }
  return out;
}

/**
 * 분류 하나(sub 가 없을 때) 또는 세부 분류 하나의 추이 — 월별(보고 있는 해의 1~12월) / 연도별(첫 기록이 있는 해 ~ 올해)
 * 그 분류의 전체 기간 거래를 한 번 받아 두고(분류 단위 캐시) 화면에서 나눠 셈
 */
function SubTrend({
  userId, kind, category, sub, year, month, mode, color,
}: {
  userId: string; kind: Kind; category: string; sub?: string; year: number; month: number; mode: Mode; color: string;
}) {
  const type = kind === 'income' ? '수입' : '지출';
  const [view, setView] = useState<'month' | 'year'>(mode === 'month' ? 'month' : 'year');
  // 그래프에서 보는 해 — 처음에는 화면의 해, 화살표로 과거 해를 따로 넘겨 볼 수 있음
  const [chartYear, setChartYear] = useState(year);
  useEffect(() => { setChartYear(year); }, [year]);
  const thisYear = toKst(new Date().toISOString()).getUTCFullYear();
  const q = useQuery({
    queryKey: financeKeys.categoryHistory(userId, type, category),
    queryFn: () => fetchCategoryHistory(userId, type, category === '미분류' ? null : category),
  });
  const rows = useMemo(
    () => (q.data
      ? q.data
        .filter((r) => sub === undefined || ((r.sub_category || '').trim() || '기타') === sub)
        .map((r) => { const k = toKst(r.date); return { y: k.getUTCFullYear(), m: k.getUTCMonth() + 1, amount: Number(r.amount) || 0 }; })
      : null),
    [q.data, sub]
  );
  // 이 항목의 첫 기록이 있는 해 (없으면 보고 있는 해)
  const firstYear = useMemo(() => (rows && rows.length ? Math.min(...rows.map((r) => r.y)) : year), [rows, year]);
  const minYear = Math.min(firstYear, year);
  const maxYear = Math.max(thisYear, year);
  const data = useMemo(() => {
    if (!rows) return null;
    if (view === 'month') {
      return Array.from({ length: 12 }, (_, i) => {
        let value = 0;
        for (const r of rows) if (r.y === chartYear && r.m === i + 1) value += r.amount;
        return { label: `${i + 1}`, value, year: chartYear, selected: mode === 'month' && chartYear === year && i + 1 === month };
      });
    }
    const from = Math.max(minYear, maxYear - 9); // 최대 10년
    return Array.from({ length: maxYear - from + 1 }, (_, i) => {
      const y = from + i;
      let value = 0;
      for (const r of rows) if (r.y === y) value += r.amount;
      return { label: `${y}`, value, year: y, selected: y === chartYear };
    });
  }, [rows, view, chartYear, year, month, mode, minYear, maxYear]);
  const yearTotal = useMemo(() => {
    if (!rows) return null;
    let t = 0;
    for (const r of rows) if (r.y === chartYear) t += r.amount;
    return t;
  }, [rows, chartYear]);

  return (
    <div className="mb-1.5 mt-0.5 rounded-lg bg-[rgb(254,252,247)] px-2 pt-2 dark:bg-gray-900/60">
      <div className="flex items-center justify-between">
        {view === 'month' ? (
          <span className="flex items-center text-[11.5px] text-gray-600 dark:text-gray-300">
            <button
              type="button"
              onClick={() => setChartYear((y) => Math.max(minYear, y - 1))}
              disabled={chartYear <= minYear}
              className="flex h-6 w-6 items-center justify-center rounded disabled:opacity-30"
              aria-label="이전 해"
            >
              <IconChevronLeft size={14} />
            </button>
            <span className="min-w-[44px] text-center font-medium tabular-nums">{chartYear}년</span>
            <button
              type="button"
              onClick={() => setChartYear((y) => Math.min(maxYear, y + 1))}
              disabled={chartYear >= maxYear}
              className="flex h-6 w-6 items-center justify-center rounded disabled:opacity-30"
              aria-label="다음 해"
            >
              <IconChevronRight size={14} />
            </button>
            {yearTotal !== null && <span className="ml-1 tabular-nums text-gray-400">합계 {won(yearTotal)}원</span>}
          </span>
        ) : (
          <span className="text-[11.5px] text-gray-500 dark:text-gray-400">연도별 · 막대를 누르면 그 해의 월별</span>
        )}
        <span className="inline-flex rounded-md bg-gray-100 p-0.5 text-[11px] dark:bg-gray-800" role="radiogroup" aria-label="그래프 단위">
          {(['month', 'year'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={view === v}
              onClick={() => setView(v)}
              className={`rounded px-2 py-0.5 ${view === v ? 'bg-white font-semibold text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'}`}
            >
              {v === 'month' ? '월간' : '연간'}
            </button>
          ))}
        </span>
      </div>
      <div className="h-[112px] [&_*:focus]:outline-none">
        {q.error ? (
          <div className="flex h-full items-center justify-center text-[11.5px] text-red-500">그래프를 불러오지 못했어요</div>
        ) : !data ? (
          <div className="flex h-full items-center justify-center text-[11.5px] text-gray-400">불러오는 중…</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 16, right: 2, bottom: 0, left: 2 }} barCategoryGap="24%">
              <XAxis dataKey="label" tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10, fill: '#9ca3af' }} />
              <YAxis hide />
              <Bar
                dataKey="value"
                radius={[3, 3, 0, 0]}
                isAnimationActive={false}
                minPointSize={0}
                style={view === 'year' ? { cursor: 'pointer' } : undefined}
                onClick={(_d: unknown, i: number) => {
                  if (view !== 'year') return;
                  setChartYear(data[i].year);
                  setView('month');
                }}
              >
                {data.map((d) => <Cell key={d.label} fill={color} fillOpacity={d.selected ? 1 : 0.5} />)}
                <LabelList
                  dataKey="value"
                  position="top"
                  offset={4}
                  fontSize={9}
                  className="fill-gray-600 dark:fill-gray-300"
                  formatter={(v: unknown) => (typeof v === 'number' && v > 0 ? shortWon(v) : '')}
                />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

export default function StatsPage() {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const now = toKst(new Date().toISOString());
  const [mode, setMode] = useState<Mode>('month');
  const [kind, setKind] = useState<View>('expense');
  const [year, setYear] = useState(now.getUTCFullYear());
  const [month, setMonth] = useState(now.getUTCMonth() + 1);
  const [openCat, setOpenCat] = useState<string | null>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [modeMenu, setModeMenu] = useState(false);
  // 주소로 처음 보여 줄 탭·보기 단위를 정할 수 있음 — 하단 Asset 탭은 /stats?view=asset&mode=all (자산 누적)로 들어옴
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const v = q.get('view');
    const m = q.get('mode');
    if (v === 'income' || v === 'expense' || v === 'asset' || v === 'debt') setKind(v);
    if (m === 'month' || m === 'year' || m === 'all') setMode(m);
  }, []);
  // 수입·지출 분류 이름 관리 창
  const [showCats, setShowCats] = useState(false);

  // ── 내역을 눌러 수정 (가계부의 거래 입력 폼) ──
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<EditableTransaction | null>(null);
  const openEdit = (r: Row) => {
    setEditing({
      id: r.id,
      date: r.date,
      amount: Number(r.amount) || 0,
      transaction_type: r.transaction_type === '수입' ? '수입' : '지출',
      is_transfer: false,
      asset: r.asset || '',
      transfer_asset: null,
      category: r.category || '',
      sub_category: r.sub_category,
      memo: r.memo,
    });
  };
  const handleEditSubmit = async (data: TransactionData) => {
    const supabase = getSupabase();
    if (!supabase || !userId || !editing) throw new Error('로그인이 필요합니다');
    // 날짜 그대로면 시각 유지, 바꾸면 원래 시:분:초를 새 날짜에 붙임 (가계부와 같은 방식)
    const dateIso = kstYmd(editing.date) === data.date
      ? editing.date
      : new Date(`${data.date}T${toKst(editing.date).toISOString().slice(11, 19)}+09:00`).toISOString();
    const { error: upErr } = await supabase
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
    if (upErr) throw upErr;
    invalidateFinance(queryClient);
  };
  const handleEditDelete = async (id: string) => {
    const supabase = getSupabase();
    if (!supabase || !userId) return;
    const { error: delErr } = await supabase.from('transactions').delete().eq('id', id).eq('user_id', userId);
    if (delErr) throw delErr;
    invalidateFinance(queryClient);
  };

  // 연 단위로 불러와 캐시 (월간·연간 모두 같은 데이터, 다시 열면 바로 표시). 전체 누적은 전체 기간을 한 번에
  const yearQ = useQuery({
    queryKey: mode === 'all' ? financeKeys.statsAll(userId ?? '') : financeKeys.statsYear(userId ?? '', year),
    queryFn: () => fetchStatsYear(userId!, mode === 'all' ? null : year),
    enabled: !!userId,
  });
  const error = yearQ.error ? (yearQ.error instanceof Error ? yearQ.error.message : '불러오지 못했습니다.') : null;
  useEffect(() => { setOpenCat(null); }, [mode, kind, year, month]);

  const yearTx = useMemo(
    () => (yearQ.data ? yearQ.data.map((r) => toTx(r as Row)).filter((t): t is Tx => !!t) : undefined),
    [yearQ.data]
  );
  const periodTx = useMemo(
    () => (yearTx ? (mode === 'month' ? yearTx.filter((t) => t.month === month) : yearTx) : []),
    [yearTx, mode, month]
  );

  const totals = useMemo(() => {
    let income = 0, expense = 0;
    for (const t of periodTx) {
      if (t.kind === 'income') income += t.amount;
      else expense += t.amount;
    }
    return { income, expense };
  }, [periodTx]);

  const isBalance = kind === 'asset' || kind === 'debt';
  // 추이 구역(AssetTrend)의 현황 목록을 원형 그래프 아래에 그리기 위한 자리
  const [trendListSlot, setTrendListSlot] = useState<HTMLDivElement | null>(null);
  // 추이 구역이 자산명별일 때의 원형 그래프 조각 (그룹별이면 null → 그룹 기준 원형 그래프)
  const [namePieRaw, setNamePie] = useState<NamePieSlice[] | null>(null);
  const namePie = isBalance ? namePieRaw : null;
  const cats = useMemo(() => (isBalance ? [] : groupByCategory(periodTx.filter((t) => t.kind === kind))), [periodTx, kind, isBalance]);

  // ── 자산·부채: 전체 거래를 한 번 받아 두고, 보고 있는 기간의 끝 시점 잔액을 화면에서 계산 ──
  const balQ = useQuery({
    queryKey: financeKeys.balanceRows(userId ?? ''),
    queryFn: () => fetchBalanceRows(userId!),
    enabled: !!userId,
  });
  const assetsQ = useQuery({
    queryKey: financeKeys.assets(userId ?? ''),
    queryFn: () => fetchAssets(userId!),
    enabled: !!userId,
  });
  const balRows = useMemo(
    () => (balQ.data ? balQ.data.map((r) => ({ ms: new Date(r.date).getTime(), r })).sort((a, b) => a.ms - b.ms) : undefined),
    [balQ.data]
  );
  // 기간 끝 / 시작 (KST). 시작 시점 잔액 = 직전 기간 말 잔액
  // 전체 누적은 끝이 없는 기간 → 지금까지의 잔액
  const periodEndIso = mode === 'all' ? '2999-01-01T00:00:00+09:00' : mode === 'year' ? kstMonthStartIso(year + 1, 1) : kstMonthStartIso(year, month + 1);
  const periodStartIso = mode === 'all' ? '1900-01-01T00:00:00+09:00' : mode === 'year' ? kstMonthStartIso(year, 1) : kstMonthStartIso(year, month);
  const excluded = useMemo(() => excludedFromTotal(assetsQ.data?.mappings ?? []), [assetsQ.data]);
  const balEnd = useMemo(() => (balRows ? balancesAt(balRows, periodEndIso, excluded) : undefined), [balRows, periodEndIso, excluded]);
  const balStart = useMemo(() => (balRows ? balancesAt(balRows, periodStartIso, excluded) : undefined), [balRows, periodStartIso, excluded]);
  const balTotals = useMemo(() => (balEnd ? { asset: sumPositive(balEnd), debt: sumNegative(balEnd) } : null), [balEnd]);
  const prevTotals = useMemo(() => (balStart ? { asset: sumPositive(balStart), debt: sumNegative(balStart) } : null), [balStart]);
  const balGroups = useMemo(
    () => (isBalance && balEnd ? groupBalances(balEnd, kind as 'asset' | 'debt', assetsQ.data?.categories ?? [], assetsQ.data?.mappings ?? []) : []),
    [isBalance, balEnd, kind, assetsQ.data]
  );
  // 오늘(지금) 기준 순자산 — 보고 있는 기간과 상관없이 항상 표시
  const nowNet = useMemo(() => {
    if (!balRows) return null;
    const bal = balancesAt(balRows, new Date(Date.now() + 1).toISOString(), excluded);
    return sumPositive(bal) - sumNegative(bal);
  }, [balRows, excluded]);
  const todayLabel = `${now.getUTCFullYear()}년 ${now.getUTCMonth() + 1}월 ${now.getUTCDate()}일`;
  const balError = balQ.error ? (balQ.error instanceof Error ? balQ.error.message : '불러오지 못했습니다.') : null;

  // ── 추이 그래프 — 수입·지출·자산·부채를 한 그래프에 ──
  // 월간·연간: 보고 있는 해의 1~12월 / 전체 누적: 첫 기록이 있는 해 ~ 올해 (연도별)
  // 수입·지출: 그 달(해)의 합계 / 자산·부채: 그 달(해) 말까지 누적된 잔액. 아직 시작하지 않은 달은 비움
  const series = useMemo(() => {
    const nowMs = Date.now();
    type Point = { m: number; label: string; income: number | null; expense: number | null; asset: number | null; debt: number | null };
    if (mode === 'all') {
      const thisYear = toKst(new Date().toISOString()).getUTCFullYear();
      const firstMs = balRows?.[0]?.ms;
      const first = firstMs !== undefined ? toKst(new Date(firstMs).toISOString()).getUTCFullYear() : yearTx?.[0]?.year ?? thisYear;
      const from = Math.max(Math.min(first, thisYear), thisYear - 11); // 최대 12년
      const short = thisYear - from + 1 > 7; // 해가 많으면 '24 처럼 줄여 씀
      return Array.from({ length: thisYear - from + 1 }, (_, i): Point => {
        const y = from + i;
        let income: number | null = null, expense: number | null = null, asset: number | null = null, debt: number | null = null;
        if (yearTx) {
          income = 0; expense = 0;
          for (const t of yearTx) {
            if (t.year !== y) continue;
            if (t.kind === 'income') income += t.amount; else expense += t.amount;
          }
        }
        if (balRows) {
          const bal = balancesAt(balRows, kstMonthStartIso(y + 1, 1), excluded);
          asset = sumPositive(bal);
          debt = sumNegative(bal);
        }
        return { m: y, label: short ? `'${String(y).slice(2)}` : `${y}`, income, expense, asset, debt };
      });
    }
    return Array.from({ length: 12 }, (_, i): Point => {
      const m = i + 1;
      const started = new Date(kstMonthStartIso(year, m)).getTime() <= nowMs;
      let income: number | null = null, expense: number | null = null, asset: number | null = null, debt: number | null = null;
      if (started && yearTx) {
        income = 0; expense = 0;
        for (const t of yearTx) {
          if (t.month !== m) continue;
          if (t.kind === 'income') income += t.amount; else expense += t.amount;
        }
      }
      if (started && balRows) {
        const bal = balancesAt(balRows, kstMonthStartIso(year, m + 1), excluded);
        asset = sumPositive(bal);
        debt = sumNegative(bal);
      }
      return { m, label: `${m}`, income, expense, asset, debt };
    });
  }, [mode, year, balRows, yearTx, excluded]);
  const hasSeries = series.some((p) => p.income || p.expense || p.asset || p.debt);
  // 한두 달만 유난히 큰 수입·지출(목돈)이 있으면 나머지 달이 바닥에 붙어 안 보임
  // → 보통 달(중앙값의 3배 이하) 기준으로 눈금 상한을 잡고, 넘는 막대는 물결 표시로 잘라 실제 금액을 위에 적음
  const flowCap = useMemo(() => {
    if (mode === 'all') return null; // 연도별은 막대가 몇 개뿐이라 자르지 않음
    const vals = series.flatMap((p) => [p.income, p.expense]).filter((v): v is number => !!v && v > 0).sort((a, b) => a - b);
    if (vals.length < 3) return null;
    const median = vals[Math.floor((vals.length - 1) / 2)];
    const limit = median * 3;
    if (vals[vals.length - 1] <= limit) return null;
    const normalMax = Math.max(...vals.filter((v) => v <= limit));
    // 보통 달 최댓값보다 20% 이상 여유를 둔 딱 떨어지는 금액
    const want = normalMax * 1.2;
    const unit = 10 ** Math.floor(Math.log10(want));
    const nice = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * unit >= want) ?? 10;
    return nice * unit;
  }, [series, mode]);
  const plotSeries = useMemo(
    () => series.map((p) => ({
      ...p,
      incomePlot: p.income !== null && flowCap ? Math.min(p.income, flowCap) : p.income,
      expensePlot: p.expense !== null && flowCap ? Math.min(p.expense, flowCap) : p.expense,
    })),
    [series, flowCap]
  );
  // 그래프의 막대·점을 누르면 그 달(전체 누적에서는 그 해)로 이동. i = 그래프에서 몇 번째인지(1부터)
  const pickMonth = (i: number) => {
    const p = series[i - 1];
    if (!p) return;
    if (mode === 'all') { setYear(p.m); setMode('year'); return; }
    setMode('month');
    setMonth(p.m);
  };

  const kindTotal =
    kind === 'income' ? totals.income : kind === 'expense' ? totals.expense : kind === 'asset' ? balTotals?.asset ?? 0 : balTotals?.debt ?? 0;
  const pieData = useMemo(
    () => (namePie
      ? namePie.map((x) => ({ name: x.name, value: x.value, icon: '' }))
      : isBalance
      ? balGroups.map((g) => ({ name: g.name, value: g.total, icon: g.icon }))
      : cats.map((c) => ({ name: c.name, value: c.total, icon: categoryIcon(c.name) }))),
    [isBalance, balGroups, cats, namePie]
  );
  // 자산명별 원형 그래프는 그 조각들의 합이 100% (그룹 하나만 골라 볼 때는 그 그룹 안에서의 비중)
  const pieTotal = namePie ? namePie.reduce((t, x) => t + x.value, 0) : kindTotal;
  const labelPos = useMemo(() => layoutLabels(pieData, pieTotal, 150), [pieData, pieTotal]);
  const tone: Tone = kind === 'income' || kind === 'asset' ? 'blue' : 'red';
  const colorAt = (i: number) => toneColor(tone, i, pieData.length);
  /** 원형 그래프 조각 색 — 자산명별이면 추이 그래프와 같은 색 */
  const pieColorAt = (i: number) => (namePie ? namePie[i]?.color ?? colorAt(i) : colorAt(i));

  const step = (dir: -1 | 1) => {
    if (mode === 'all') return;
    if (mode === 'year') { setYear((y) => y + dir); return; }
    let m = month + dir, y = year;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    setMonth(m);
    setYear(y);
  };

  const loading = isBalance ? !balRows && !balError : !yearTx && !error;
  const shownError = isBalance ? balError : error;
  const tabAmount = (v: View): number | null =>
    v === 'income' || v === 'expense'
      ? (yearTx ? totals[v] : null)
      : (balTotals ? balTotals[v] : null);
  // 기간 동안의 변화 (자산·부채 탭)
  const periodDelta = isBalance && balTotals && prevTotals ? balTotals[kind as 'asset' | 'debt'] - prevTotals[kind as 'asset' | 'debt'] : null;
  const netWorth = balTotals ? balTotals.asset - balTotals.debt : null;
  const isCurrentOrFuture = new Date(periodEndIso).getTime() > Date.now();
  const periodLabel = mode === 'all' ? '전체 누적' : mode === 'year' ? `${year}년` : `${year}년 ${month}월`;

  return (
    <AuthGuard>
      <div className="min-h-screen bg-[rgb(254,252,247)] dark:bg-gray-900 pb-28">

        {/* 상단 고정: 기간 · 월간/연간 · 수입/지출/자산/부채 탭 */}
        <div className="sticky top-16 z-40 bg-[rgb(254,252,247)]/95 dark:bg-gray-900/95 backdrop-blur">
          <div className={APP_HORIZONTAL_CONTAINER}>
            <div className="flex items-center gap-1 pt-2 pb-1">
              <button type="button" onClick={() => step(-1)} disabled={mode === 'all'} className="flex h-9 w-8 items-center justify-center text-gray-600 disabled:opacity-25 dark:text-gray-300" aria-label="이전">
                <IconChevronLeft size={20} />
              </button>
              <span className="min-w-[104px] text-center text-[17px] font-semibold tabular-nums text-gray-900 dark:text-white">{periodLabel}</span>
              <button type="button" onClick={() => step(1)} disabled={mode === 'all'} className="flex h-9 w-8 items-center justify-center text-gray-600 disabled:opacity-25 dark:text-gray-300" aria-label="다음">
                <IconChevronRight size={20} />
              </button>
              <button
                type="button"
                onClick={() => setShowCats(true)}
                className="ml-auto flex h-9 w-9 items-center justify-center rounded-lg text-gray-600 dark:text-gray-300"
                aria-label="수입·지출 분류 관리"
                title="수입·지출 분류 관리"
              >
                <IconTags size={20} stroke={1.8} />
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setModeMenu((v) => !v)}
                  className="flex items-center gap-1 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-800 dark:text-gray-100"
                  aria-haspopup="listbox"
                  aria-expanded={modeMenu}
                >
                  {MODE_LABEL[mode]}
                  <IconChevronDown size={14} />
                </button>
                {modeMenu && (
                  <ul role="listbox" className="absolute right-0 mt-1 w-28 overflow-hidden rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg z-10">
                    {(['month', 'year', 'all'] as Mode[]).map((m) => (
                      <li key={m}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={mode === m}
                          onClick={() => { setMode(m); setModeMenu(false); }}
                          className={`w-full px-3 py-2 text-left text-sm ${mode === m ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-600 dark:text-gray-300'} hover:bg-gray-50 dark:hover:bg-gray-700`}
                        >
                          {MODE_LABEL[m]}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="grid grid-cols-4 border-b border-gray-200 dark:border-gray-700" role="tablist">
              {VIEWS.map(({ key: k, label }) => {
                const amount = tabAmount(k);
                return (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={kind === k}
                    onClick={() => setKind(k)}
                    className={`relative min-w-0 px-0.5 pt-2 pb-2.5 text-center ${kind === k ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-400'}`}
                  >
                    <span className="block text-[14px]">{label}</span>
                    <span className="block truncate text-[11.5px] tabular-nums">{amount === null ? '—' : `${won(amount)}원`}</span>
                    {kind === k && <span className={`absolute inset-x-0 bottom-0 h-[3px] ${k === 'income' || k === 'asset' ? 'bg-blue-500' : 'bg-red-500'}`} />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <main className={APP_HORIZONTAL_CONTAINER}>
          {shownError && <div className="mt-3 rounded-xl bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-600">{shownError}</div>}

          {/* 오늘 기준 순자산 */}
          {nowNet !== null && (
            <div className="flex items-baseline justify-between gap-2 border-b border-gray-200 py-3 dark:border-gray-700">
              <span className="text-[13px] text-gray-500 dark:text-gray-400">
                순자산 <span className="text-[12px] text-gray-400">{todayLabel} 현재</span>
              </span>
              <span className="text-[19px] font-semibold tabular-nums tracking-tight text-gray-900 dark:text-white">
                {nowNet < 0 ? '−' : ''}{won(Math.abs(nowNet))}원
              </span>
            </div>
          )}

          {/* 월별 추이 — 막대: 수입·지출(왼쪽 눈금) / 선: 자산·부채(오른쪽 눈금) */}
          {hasSeries && (
            <section className="border-b border-gray-200 pt-3 pb-1 dark:border-gray-700" aria-label={mode === 'all' ? '연도별 수입·지출·자산·부채' : `${year}년 월별 수입·지출·자산·부채`}>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[12px] text-gray-500 dark:text-gray-400">
                <span className="text-[12.5px] font-medium text-gray-800 dark:text-gray-100">{mode === 'all' ? '연도별 추이' : `${year}년 월별 추이`}</span>
                <span className="flex items-center gap-2.5">
                  {SERIES.map((sr) => (
                    <span key={sr.key} className="inline-flex items-center gap-1">
                      {sr.line
                        ? (
                          <svg aria-hidden="true" width="16" height="6" className="text-gray-800 dark:text-gray-100">
                            <line x1="1" y1="3" x2="15" y2="3" stroke={sr.color} strokeWidth="1.8" strokeLinecap="round" strokeDasharray={sr.dash} />
                          </svg>
                        )
                        : <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: sr.color }} />}
                      {sr.label}
                    </span>
                  ))}
                </span>
              </div>
              <div className="mt-1 h-[190px] text-gray-800 dark:text-gray-100 [&_*:focus]:outline-none">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={plotSeries} margin={{ top: 16, right: 0, bottom: 0, left: 0 }} barCategoryGap="18%" barGap={2}>
                    <CartesianGrid yAxisId="flow" vertical={false} stroke="currentColor" strokeOpacity={0.07} />
                    <XAxis dataKey="label" tickLine={false} axisLine={false} interval={0} padding={{ left: 6, right: 6 }} tick={{ fontSize: 10, fill: '#9ca3af' }} />
                    <YAxis
                      yAxisId="flow"
                      width={38}
                      domain={flowCap ? [0, flowCap] : [0, 'auto']}
                      ticks={flowCap ? [0, flowCap / 2, flowCap] : undefined}
                      tickLine={false}
                      axisLine={false}
                      tickCount={4}
                      tick={{ fontSize: 9, fill: '#9ca3af' }}
                      tickFormatter={(v: number) => shortWon(v).replace(/(\.\d*?)0+억$/, '$1억').replace(/\.억$/, '억')}
                    />
                    <YAxis
                      yAxisId="stock"
                      orientation="right"
                      width={40}
                      tickLine={false}
                      axisLine={false}
                      tickCount={4}
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 9, fill: '#9ca3af' }}
                      tickFormatter={(v: number) => shortWon(v).replace(/(\.\d*?)0+억$/, '$1억').replace(/\.억$/, '억')}
                    />
                    {mode === 'month' && (
                      <ReferenceArea yAxisId="flow" x1={`${month}`} x2={`${month}`} fill="currentColor" fillOpacity={0.05} strokeOpacity={0} />
                    )}
                    {SERIES.filter((sr) => !sr.line).map((sr) => (
                      <Bar
                        key={sr.key}
                        yAxisId="flow"
                        dataKey={`${sr.key}Plot`}
                        fill={sr.color}
                        isAnimationActive={false}
                        onClick={(_d: unknown, i: number) => pickMonth(i + 1)}
                        style={{ cursor: 'pointer' }}
                        shape={(b: { x?: number; y?: number; width?: number; height?: number; payload?: Record<string, number | string | null> }) => {
                          const x = Number(b.x) || 0, y = Number(b.y) || 0, w = Number(b.width) || 0, h = Number(b.height) || 0;
                          if (h <= 0 || w <= 0) return <g />;
                          const actual = Number(b.payload?.[sr.key]) || 0;
                          const cut = flowCap !== null && actual > flowCap;
                          const r = Math.min(3, w / 2);
                          // 잘린 자리: 위에서 9~16px 을 배경색으로 비우고 물결 두 줄 (막대보다 양쪽 4px 넓게)
                          const x0 = x - 4, ww = w + 8;
                          const wave = (yy: number) => `M${x0},${yy}q${ww / 4},-3.5 ${ww / 2},0t${ww / 2},0`;
                          return (
                            <g>
                              <path d={`M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`} fill={sr.color} />
                              {cut && (
                                <>
                                  <rect x={x - 1} y={y + 9} width={w + 2} height={7} className="fill-[rgb(254,252,247)] dark:fill-gray-900" />
                                  <path d={wave(y + 9)} fill="none" stroke={sr.color} strokeWidth={1.4} strokeLinecap="round" />
                                  <path d={wave(y + 16)} fill="none" stroke={sr.color} strokeWidth={1.4} strokeLinecap="round" />
                                  <text x={x + w / 2} y={y - 4} textAnchor="middle" fontSize={9} fontWeight={600} className="fill-gray-600 dark:fill-gray-300">
                                    {shortWon(actual)}
                                  </text>
                                </>
                              )}
                            </g>
                          );
                        }}
                      />
                    ))}
                    {SERIES.filter((sr) => sr.line).map((sr) => (
                      <Line
                        key={sr.key}
                        yAxisId="stock"
                        dataKey={sr.key}
                        type="monotone"
                        stroke={sr.color}
                        strokeWidth={1.6}
                        strokeDasharray={sr.dash}
                        strokeLinecap="round"
                        isAnimationActive={false}
                        activeDot={false}
                        dot={(d: { cx?: number; cy?: number; index?: number; value?: number | null }) => {
                          if (d.value === null || d.value === undefined || d.cx === undefined || d.cy === undefined) return <g key={d.index} />;
                          const sel = mode === 'month' && d.index === month - 1;
                          // 고른 달만 속이 빈 점으로 표시. 나머지는 누를 자리만 두고 안 보이게
                          return (
                            <circle
                              key={d.index}
                              cx={d.cx}
                              cy={d.cy}
                              r={sel ? 3.5 : 7}
                              stroke={sr.color}
                              strokeWidth={sel ? 1.6 : 0}
                              className={sel ? 'fill-[rgb(254,252,247)] dark:fill-gray-900' : 'fill-transparent'}
                              style={{ cursor: 'pointer' }}
                              onClick={() => pickMonth((d.index ?? 0) + 1)}
                            />
                          );
                        }}
                      />
                    ))}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </section>
          )}

          {loading ? (
            <div className="py-6">
              <div className="mx-auto h-56 w-56 animate-pulse rounded-full bg-gray-100 dark:bg-gray-800" />
              <div className="mt-6 space-y-2">
                {[0, 1, 2, 3].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />)}
              </div>
            </div>
          ) : pieData.length === 0 ? (
            <div className="py-20 text-center text-sm text-gray-400">
              {isBalance
                ? `${mode === 'all' ? '지금' : `${periodLabel} 말`} 기준 ${kind === 'asset' ? '자산' : '부채'}이 없어요`
                : `${mode === 'all' ? '' : `${periodLabel} `}${kind === 'expense' ? '지출' : '수입'} 기록이 없어요`}
            </div>
          ) : (
            <>
              {/* 자산·부채: 기준 시점 · 기간 동안의 변화 · 순자산 */}
              {isBalance && (
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 pt-3 text-[12.5px] text-gray-500 dark:text-gray-400">
                  <span>{isCurrentOrFuture ? '지금까지' : `${periodLabel} 말`} 기준</span>
                  {periodDelta !== null && mode !== 'all' && (
                    <span className="tabular-nums">
                      {mode === 'year' ? '한 해 동안' : '한 달 동안'}{' '}
                      <span className="font-medium text-gray-800 dark:text-gray-100">
                        {periodDelta > 0 ? '+' : periodDelta < 0 ? '−' : ''}{won(Math.abs(periodDelta))}원
                      </span>
                    </span>
                  )}
                  {netWorth !== null && (
                    <span className="ml-auto tabular-nums">
                      순자산 <span className="font-medium text-gray-800 dark:text-gray-100">{netWorth < 0 ? '−' : ''}{won(Math.abs(netWorth))}원</span>
                    </span>
                  )}
                </div>
              )}

              {/* 자산·부채: 그룹별 · 자산명별 추이 (월간·연간은 그 해 1~12월, 전체 누적은 연도별) */}
              {isBalance && balRows && userId && (
                <AssetTrend
                  userId={userId}
                  balRows={balRows}
                  excluded={excluded}
                  categories={assetsQ.data?.categories ?? []}
                  mappings={assetsQ.data?.mappings ?? []}
                  side={kind as 'asset' | 'debt'}
                  mode={mode}
                  year={year}
                  month={month}
                  colorAt={(i) => toneColor(tone, i, 8)}
                  onPick={pickMonth}
                  listSlot={trendListSlot}
                  onNamePie={setNamePie}
                />
              )}

              {/* 원형 그래프 */}
              <div className="h-[300px] border-b border-gray-200 dark:border-gray-700">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                    <Pie
                      data={pieData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      outerRadius={OUTER_R}
                      startAngle={90}
                      endAngle={-270}
                      stroke="rgb(254,252,247)"
                      strokeWidth={pieData.length > 1 ? 1 : 0}
                      isAnimationActive={false}
                      labelLine={false}
                      label={(props: PieLabelRenderProps) => {
                        const pos = labelPos.get(Number(props.index));
                        if (!pos) return null;
                        const cx = Number(props.cx) || 0;
                        const cy = Number(props.cy) || 0;
                        // 라벨이 그래프 영역 밖으로 잘리지 않게 (글자 폭 대략 추정)
                        const icon = pieData[Number(props.index)]?.icon ?? '';
                        const estW = [...`${pos.name}`].length * 12.5 + (icon ? 22 : 4);
                        const rawX = cx + pos.lx;
                        const x = pos.right ? Math.min(rawX, cx * 2 - estW - 2) : Math.max(rawX, estW + 2);
                        const y = cy + pos.ly;
                        const elbowX = x + (pos.right ? -8 : 8);
                        const color = pieColorAt(Number(props.index));
                        return (
                          <g>
                            <path
                              d={`M${cx + pos.ex},${cy + pos.ey}L${elbowX},${y}L${x - (pos.right ? 2 : -2)},${y}`}
                              stroke={color}
                              strokeWidth={1.2}
                              fill="none"
                            />
                            <text x={x} y={y} textAnchor={pos.right ? 'start' : 'end'} className="fill-gray-800 dark:fill-gray-100">
                              <tspan x={x} dy="-0.15em" fontSize={12} fontWeight={600}>{icon ? `${icon} ${pos.name}` : pos.name}</tspan>
                              <tspan x={x} dy="1.25em" fontSize={11} className="fill-gray-500 dark:fill-gray-400">{`${(pos.pct * 100).toFixed(1)} %`}</tspan>
                            </text>
                          </g>
                        );
                      }}
                      onClick={(d: { name?: string }) => !namePie && d?.name && setOpenCat((o) => (o === d.name ? null : d.name!))}
                    >
                      {pieData.map((c, i) => <Cell key={c.name} fill={pieColorAt(i)} style={{ cursor: namePie ? 'default' : 'pointer' }} />)}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              </div>

              {/* 자산·부채: 그룹별·자산명별 현황 (추이 구역의 목록을 원형 그래프 아래에 둠) */}
              {isBalance && <div ref={setTrendListSlot} />}

              {/* 자산·부채: 그룹 → 계좌 (자산명별로 볼 때는 위의 자산명별 현황이 대신함) */}
              {isBalance && !namePie && (
                <>
                  <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                    {balGroups.map((g, i) => {
                      const pct = kindTotal > 0 ? (g.total / kindTotal) * 100 : 0;
                      const open = openCat === g.name;
                      return (
                        <li key={g.name}>
                          <button
                            type="button"
                            onClick={() => setOpenCat(open ? null : g.name)}
                            className="flex w-full items-center gap-3 px-1 py-3.5 text-left"
                            aria-expanded={open}
                          >
                            <span
                              className="w-12 shrink-0 rounded-md py-1 text-center text-[13px] font-medium tabular-nums"
                              style={{ backgroundColor: colorAt(i), color: onTone(colorAt(i)) }}
                            >
                              {pct >= 1 ? Math.round(pct) : pct.toFixed(1)}%
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[15px] text-gray-900 dark:text-gray-100">
                              {g.icon && <span className="mr-1">{g.icon}</span>}
                              {g.name}
                              <span className="ml-1.5 text-[11px] text-gray-400">{g.items.length}개</span>
                            </span>
                            <span className="shrink-0 text-[15px] tabular-nums text-gray-900 dark:text-gray-100">{won(g.total)}원</span>
                          </button>
                          {open && (
                            <ul className="mb-2 rounded-lg bg-gray-50 dark:bg-gray-800/60 px-3 py-1.5">
                              {g.items.map((it) => (
                                <li key={it.name} className="flex items-baseline justify-between gap-2 py-1 text-[13px]">
                                  <span className="min-w-0 truncate text-gray-600 dark:text-gray-300">{it.name}</span>
                                  <span className="shrink-0 tabular-nums text-gray-700 dark:text-gray-200">{won(it.amount)}원</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-2 text-[11px] text-gray-400">
                    그 시점까지의 거래를 더한 계좌별 잔액이에요. 잔액이 0보다 크면 자산, 작으면 부채로 셉니다. 그룹은 자산 화면과 같아요.
                  </p>
                </>
              )}

              {/* 항목 목록 */}
              {!isBalance && (
              <>
              <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                {cats.map((c, i) => {
                  const pct = kindTotal > 0 ? (c.total / kindTotal) * 100 : 0;
                  const open = openCat === c.name;
                  return (
                    <li key={c.name}>
                      <button
                        type="button"
                        onClick={() => setOpenCat(open ? null : c.name)}
                        className="flex w-full items-center gap-3 px-1 py-3.5 text-left"
                        aria-expanded={open}
                      >
                        <span
                          className="w-12 shrink-0 rounded-md py-1 text-center text-[13px] font-medium tabular-nums"
                          style={{ backgroundColor: colorAt(i), color: onTone(colorAt(i)) }}
                        >
                          {pct >= 1 ? Math.round(pct) : pct.toFixed(1)}%
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[15px] text-gray-900 dark:text-gray-100">
                          <span className="mr-1">{categoryIcon(c.name)}</span>
                          {c.name}
                        </span>
                        <span className="shrink-0 text-[15px] tabular-nums text-gray-900 dark:text-gray-100">{won(c.total)}원</span>
                      </button>
                      {open && (
                        <div className="mb-2 rounded-lg bg-gray-50 dark:bg-gray-800/60 px-3 py-1.5">
                          {/* 분류 전체의 월간·연간 그래프 (세부 분류 그래프와 같은 모양) */}
                          {userId && (
                            <SubTrend
                              userId={userId}
                              kind={kind as Kind}
                              category={c.name}
                              year={year}
                              month={month}
                              mode={mode}
                              color={colorAt(i)}
                            />
                          )}
                        <ul>
                          {c.subs.map((s) => {
                            // 세부 분류가 하나뿐이면 바로 펼침
                            const subKey = `${c.name}|${s.name}`;
                            const subOpen = c.subs.length === 1 || openSub === subKey;
                            return (
                              <li key={s.name} className="py-0.5">
                                <button
                                  type="button"
                                  onClick={() => setOpenSub(openSub === subKey ? null : subKey)}
                                  aria-expanded={subOpen}
                                  className="flex w-full items-baseline justify-between gap-2 py-1 text-left text-[13px]"
                                >
                                  <span className="min-w-0 truncate text-gray-600 dark:text-gray-300">
                                    {s.name}
                                    <span className="ml-1.5 text-[11px] text-gray-400">{s.count}건</span>
                                  </span>
                                  <span className="shrink-0 tabular-nums text-gray-700 dark:text-gray-200">{won(s.total)}원</span>
                                </button>
                                {subOpen && userId && c.subs.length > 1 && (
                                  <SubTrend
                                    userId={userId}
                                    kind={kind as Kind}
                                    category={c.name}
                                    sub={s.name}
                                    year={year}
                                    month={month}
                                    mode={mode}
                                    color={colorAt(i)}
                                  />
                                )}
                                {subOpen && (
                                  <ul className="mb-1 border-l-2 border-gray-200 dark:border-gray-700 pl-2">
                                    {s.items.map((t, idx) => {
                                      const k = toKst(t.date);
                                      return (
                                        <li key={t.raw.id || `${t.date}-${idx}`}>
                                          <button
                                            type="button"
                                            onClick={() => openEdit(t.raw)}
                                            className="flex w-full items-baseline gap-2 rounded py-1 text-left text-[12px] hover:bg-gray-100 dark:hover:bg-gray-700/50"
                                            aria-label={`${t.label} ${won(t.amount)}원 수정`}
                                          >
                                            <span className="shrink-0 tabular-nums text-gray-400">
                                              {mode === 'all' ? `${String(k.getUTCFullYear()).slice(2)}.` : ''}{String(k.getUTCMonth() + 1).padStart(2, '0')}.{String(k.getUTCDate()).padStart(2, '0')}
                                            </span>
                                            <span className="min-w-0 flex-1 truncate text-gray-600 dark:text-gray-300">{t.label}</span>
                                            <span className="shrink-0 tabular-nums text-gray-600 dark:text-gray-300">{won(t.amount)}원</span>
                                          </button>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              </>
              )}
            </>
          )}
        </main>
      </div>

      <TransactionForm
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        onSubmit={handleEditSubmit}
        editing={editing}
        onDelete={handleEditDelete}
      />
      <CategoryRenameSheet
        isOpen={showCats}
        onClose={() => setShowCats(false)}
        initialType={kind === 'income' ? '수입' : '지출'}
      />
    </AuthGuard>
  );
}
