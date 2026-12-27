'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import { IconChevronLeft, IconChevronRight, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { fetchPeriodTransactions, financeKeys, type BalanceRow, type PeriodTxRow } from '../../lib/financeQueries';
import { kstMonthStartIso, toKst, won } from '../ledger/ledgerUtils';
import { makeGroupResolver, type AssetCategory, type AssetMapping } from '../assets/assetGroups';

/**
 * 통계 › 자산·부채 탭의 "그룹별 · 자산명별 추이"
 * - 그룹별: 자산 화면의 그룹 단위로 쌓은 막대
 * - 자산명별: 같은 자산명의 계좌를 그룹과 상관없이 합쳐 그룹별과 같은 모양(쌓은 막대)으로 (예: S&P500 1호~5호 → S&P500)
 * - 가로축은 화면의 보기 단위를 따름 — 월간·연간: 그 해 1~12월 말 잔액 / 전체 누적: 첫 기록이 있는 해 ~ 올해 말 잔액
 * 전체 거래(balRows)를 한 번 훑어 시점별 계좌 잔액을 만들고 화면에서 묶어 셈 (DB 변경 없음)
 */

type Mode = 'month' | 'year' | 'all';
type Dim = 'group' | 'name';

/** 그래프에 따로 그리는 계열 수 (나머지는 "그 외"로 합침) */
const TOP = 6;

/**
 * 계좌의 자산명 — 자산 편집의 "자산명" 칸이 있으면 그 값, 없으면 계좌 이름에서 끝의 "1호"·"2호" 같은 번호를 뗀 이름.
 * (S&P500 1호 → S&P500, 금 2호 → 금. 301호 같은 세 자리 호수는 주소라서 그대로 둠)
 */
export function assetProductName(account: string, productByAccount: Map<string, string>): string {
  const typed = (productByAccount.get(account) ?? '').trim();
  if (typed) return typed;
  const stripped = account.trim().replace(/\s+\d{1,2}\s*호$/, '').trim();
  return stripped || account.trim();
}

export interface NamePieSlice {
  name: string;
  value: number;
  color: string;
}

/** "소액 숨기기"를 켰을 때 목록에서 감추는 기준 (이 금액 미만) */
const SMALL = 500_000;
const HIDE_SMALL_KEY = 'll.stats.hideSmall';

/** 그 외로 합친 조각 색 */
const REST_COLOR = '#c9c5b8';

/** untils(오름차순) 각 시점 이전 거래까지 더한 계좌별 잔액 — 한 번만 훑음. 계산식은 자산 화면과 같음 */
function snapshots(rows: { ms: number; r: BalanceRow }[], untils: number[], excluded: Set<string>): Map<string, number>[] {
  const cur = new Map<string, number>();
  const add = (name: string | null, v: number) => {
    if (!name) return;
    cur.set(name, (cur.get(name) ?? 0) + v);
  };
  const out: Map<string, number>[] = [];
  let i = 0;
  for (const until of untils) {
    for (; i < rows.length && rows[i].ms < until; i++) {
      const r = rows[i].r;
      const amt = Number(r.amount) || 0;
      if (r.transaction_type === '수입') add(r.asset, amt);
      else if (r.transaction_type === '지출') add(r.asset, -amt);
      else if (r.transaction_type === '자산이체') { add(r.asset, -amt); add(r.transfer_asset, amt); }
    }
    const snap = new Map(cur);
    for (const name of excluded) snap.delete(name);
    out.push(snap);
  }
  return out;
}

function shortWon(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e8) return `${(v / 1e8).toFixed(a >= 1e10 ? 0 : a >= 1e9 ? 1 : 2)}억`.replace(/(\.\d*?)0+억$/, '$1억').replace(/\.억$/, '억');
  if (a >= 1e4) return `${Math.round(v / 1e4).toLocaleString('ko-KR')}만`;
  return Math.round(v).toLocaleString('ko-KR');
}

interface Series {
  key: string;
  label: string;
  icon: string;
  /** vals[0] = 첫 시점 직전(기간 시작) 잔액, vals[j + 1] = j번째 시점. 아직 오지 않은 시점은 null */
  vals: (number | null)[];
  /** 고른 시점에 이 묶음에 속한 계좌와 금액 */
  accounts: { name: string; amount: number; group: string }[];
}

function Spark({ vals, color }: { vals: (number | null)[]; color: string }) {
  const pts = vals.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null);
  if (pts.length < 2) return <span className="inline-block h-6 w-14 shrink-0" aria-hidden="true" />;
  const lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v));
  const span = hi - lo || 1;
  const n = Math.max(vals.length - 1, 1);
  const d = pts.map((p) => `${(2 + (p.i / n) * 52).toFixed(1)},${(hi === lo ? 12 : 21 - ((p.v - lo) / span) * 18).toFixed(1)}`).join(' ');
  return (
    <svg viewBox="0 0 56 24" width="56" height="24" className="shrink-0" aria-hidden="true">
      <polyline points={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function AssetTrend({
  userId, balRows, excluded, categories, mappings, side, mode, year, month, colorAt, onPick, listSlot, onNamePie,
}: {
  userId: string;
  balRows: { ms: number; r: BalanceRow }[];
  excluded: Set<string>;
  categories: AssetCategory[];
  mappings: AssetMapping[];
  side: 'asset' | 'debt';
  mode: Mode;
  year: number;
  month: number;
  /** i번째 계열 색 (통계 화면의 색 가족) */
  colorAt: (i: number) => string;
  /** 내역 창의 "이 달(해) 보기" — 그래프에서 몇 번째 시점인지(1부터) */
  onPick: (i: number) => void;
  /** 그룹별·자산명별 현황 목록을 그릴 자리 (없으면 그래프 바로 아래) */
  listSlot?: HTMLElement | null;
  /**
   * 자산명별로 보고 있을 때 원형 그래프에 쓸 조각 (추이 그래프와 같은 항목·같은 색, 고른 시점 금액). 그룹별이면 null.
   * 화면의 원형 그래프가 추이 그래프와 같은 기준을 따르게 하려고 알려 줌
   */
  onNamePie?: (slices: NamePieSlice[] | null) => void;
}) {
  const [dim, setDim] = useState<Dim>('group');
  /** 자산명별에서 한 그룹만 볼 때 그 그룹 key (null = 전체) */
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  /** 자산명 하나만 크게 볼 때 그 key */
  const [focus, setFocus] = useState<string | null>(null);
  /** 50만원 미만 소액을 현황 목록에서 숨길지 (합계·그래프에는 그대로 포함). 기기에 기억 */
  const [hideSmall, setHideSmall] = useState(false);
  useEffect(() => {
    try { setHideSmall(window.localStorage.getItem(HIDE_SMALL_KEY) === '1'); } catch { /* 저장소를 못 쓰면 끈 채로 */ }
  }, []);
  const toggleHideSmall = () => {
    setHideSmall((v) => {
      try { window.localStorage.setItem(HIDE_SMALL_KEY, v ? '0' : '1'); } catch { /* 기억만 안 됨 */ }
      return !v;
    });
  };
  /** 그룹별 현황에서 펼친 그룹 key (그 그룹의 계좌 목록을 줄 아래에 보여 줌) */
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  useEffect(() => { setFocus(null); setGroupFilter(null); setOpenGroup(null); }, [side]);
  /** 그래프에서 누른 시점 (그 달·그 해 말의 현황을 아래에 보여 줌). null = 닫힘 */
  const [picked, setPicked] = useState<number | null>(null);
  /** 누른 시점 창에서 현황 대신 그 기간의 거래 내역을 볼 때 true */
  const [pickedTx, setPickedTx] = useState(false);
  useEffect(() => { if (picked === null) setPickedTx(false); }, [picked]);
  useEffect(() => { setPicked(null); }, [side, mode, year, dim, groupFilter, focus]);
  // 현황 목록이 원형 그래프 아래에 있을 때, 목록을 눌러 그래프가 바뀌면 그래프가 보이게 위로 올려 줌
  const rootRef = useRef<HTMLElement>(null);
  const reveal = () => {
    if (!listSlot) return;
    window.setTimeout(() => rootRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
  };

  const sideLabel = side === 'asset' ? '자산' : '부채';

  // 가로축 시점 (화면의 추이 그래프와 같은 규칙)
  const axis = useMemo(() => {
    const nowMs = Date.now();
    if (mode === 'all') {
      const thisYear = toKst(new Date().toISOString()).getUTCFullYear();
      const first = balRows[0] ? toKst(new Date(balRows[0].ms).toISOString()).getUTCFullYear() : thisYear;
      const from = Math.max(Math.min(first, thisYear), thisYear - 11);
      const short = thisYear - from + 1 > 7;
      return {
        leadMs: new Date(kstMonthStartIso(from, 1)).getTime(),
        points: Array.from({ length: thisYear - from + 1 }, (_, i) => {
          const y = from + i;
          return { label: short ? `'${String(y).slice(2)}` : `${y}`, long: `${y}년`, untilMs: new Date(kstMonthStartIso(y + 1, 1)).getTime(), started: true };
        }),
      };
    }
    return {
      leadMs: new Date(kstMonthStartIso(year, 1)).getTime(),
      points: Array.from({ length: 12 }, (_, i) => ({
        label: `${i + 1}`,
        long: `${i + 1}월`,
        untilMs: new Date(kstMonthStartIso(year, i + 2)).getTime(),
        started: new Date(kstMonthStartIso(year, i + 1)).getTime() <= nowMs,
      })),
    };
  }, [mode, year, balRows]);

  const snaps = useMemo(
    () => snapshots(balRows, [axis.leadMs, ...axis.points.map((p) => p.untilMs)], excluded),
    [balRows, axis, excluded]
  );

  // 고른 시점: 월간은 보고 있는 달, 그 외는 마지막으로 시작한 시점
  const lastStarted = axis.points.reduce((acc, p, i) => (p.started ? i : acc), -1);
  const sel = mode === 'month' && axis.points[month - 1]?.started ? month - 1 : lastStarted;

  const resolver = useMemo(() => makeGroupResolver(categories, mappings), [categories, mappings]);
  const productByAccount = useMemo(
    () => new Map(mappings.map((m) => [m.asset_name, (m.product_name ?? '').trim()])),
    [mappings]
  );

  /** 한 기준(그룹 / 자산명)으로 묶은 계열 — 고른 시점 금액이 큰 순 */
  const build = (by: Dim, onlyGroup: string | null): Series[] => {
    const map = new Map<string, Series>();
    snaps.forEach((snap, j) => {
      const started = j === 0 || axis.points[j - 1].started;
      if (!started) return;
      for (const [account, balance] of snap) {
        if (side === 'asset' ? balance <= 0 : balance >= 0) continue;
        const g = resolver.groupOf(account);
        if (onlyGroup && g.key !== onlyGroup) continue;
        const key = by === 'group' ? g.key : assetProductName(account, productByAccount);
        let s = map.get(key);
        if (!s) {
          s = {
            key,
            label: by === 'group' ? g.name : key,
            icon: by === 'group' ? g.icon : '',
            vals: snaps.map((_, k) => (k === 0 || axis.points[k - 1].started ? 0 : null)),
            accounts: [],
          };
          map.set(key, s);
        }
        const amount = Math.abs(balance);
        s.vals[j] = (s.vals[j] ?? 0) + amount;
        if (j === sel + 1) s.accounts.push({ name: account, amount, group: g.name });
      }
    });
    const at = (s: Series) => s.vals[sel + 1] ?? 0;
    const peak = (s: Series) => Math.max(...s.vals.map((v) => v ?? 0));
    const list = [...map.values()].filter((s) => peak(s) > 0);
    list.forEach((s) => s.accounts.sort((a, b) => b.amount - a.amount));
    return list.sort((a, b) => at(b) - at(a) || peak(b) - peak(a));
  };

  const groupSeries = useMemo(() => build('group', null), [snaps, side, resolver, sel]); // eslint-disable-line react-hooks/exhaustive-deps
  const nameSeries = useMemo(() => build('name', groupFilter), [snaps, side, resolver, productByAccount, groupFilter, sel]); // eslint-disable-line react-hooks/exhaustive-deps
  const series = dim === 'group' ? groupSeries : nameSeries;
  const focused = dim === 'name' && focus ? nameSeries.find((s) => s.key === focus) ?? null : null;

  // 자산명별일 때 원형 그래프 조각 — 추이 그래프와 같은 순서·색 (큰 6개 + 그 외)
  const namePie = useMemo((): NamePieSlice[] | null => {
    if (dim !== 'name' || sel < 0) return null;
    const live = nameSeries.map((s, k) => ({ s, k, v: s.vals[sel + 1] ?? 0 })).filter((x) => x.v > 0);
    if (live.length === 0) return null;
    const head = live.filter((x) => x.k < TOP).map((x) => ({ name: x.s.label, value: x.v, color: colorAt(x.k) }));
    const tail = live.filter((x) => x.k >= TOP);
    if (tail.length > 0) head.push({ name: `그 외 ${tail.length}개`, value: tail.reduce((t, x) => t + x.v, 0), color: REST_COLOR });
    return head;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dim, nameSeries, sel]);
  const namePieKey = namePie ? namePie.map((x) => `${x.name}:${x.value}:${x.color}`).join('|') : '';
  useEffect(() => {
    onNamePie?.(namePie);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namePieKey]);
  useEffect(() => () => { onNamePie?.(null); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (sel < 0 || groupSeries.length === 0) return null;

  const total = series.reduce((t, s) => t + (s.vals[sel + 1] ?? 0), 0);
  const top = series.slice(0, TOP);
  const rest = series.slice(TOP);
  // 증감 기준: 월간 = 직전 달 말 대비, 연간 = 그 해 시작 대비, 전체 누적 = 표시 안 함
  const deltaOf = (s: Series): number | null => {
    const now = s.vals[sel + 1];
    if (now === null || mode === 'all') return null;
    const base = mode === 'month' ? s.vals[sel] : s.vals[0];
    return base === null ? null : now - base;
  };
  /** 계좌 하나의 증감 (같은 기준). 기준 시점에 이쪽(자산/부채) 잔액이 아니었으면 0에서 시작한 것으로 셈 */
  const accountDelta = (account: string): number | null => {
    if (mode === 'all') return null;
    const sideAmount = (snap: Map<string, number> | undefined) => {
      const b = snap?.get(account) ?? 0;
      return (side === 'asset' ? b > 0 : b < 0) ? Math.abs(b) : 0;
    };
    return sideAmount(snaps[sel + 1]) - sideAmount(snaps[mode === 'month' ? sel : 0]);
  };
  const deltaLabel = mode === 'month' ? `${axis.points[sel].long} 한 달 증감` : mode === 'year' ? `${year}년 증감` : '지금 잔액';
  const title = mode === 'all' ? '연도별' : `${year}년`;
  const axisTick = { fontSize: 10, fill: '#9ca3af' };
  const yTick = { fontSize: 9, fill: '#9ca3af' };

  const signed = (d: number) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${shortWon(Math.abs(d))}`;
  const deltaCls = (d: number) => {
    if (d === 0) return 'text-gray-400';
    // 자산은 늘면 파랑, 부채는 늘면 빨강
    const good = side === 'asset' ? d > 0 : d < 0;
    return good ? 'text-blue-700 dark:text-blue-400' : 'text-red-700 dark:text-red-400';
  };

  /** 이쪽(자산/부채)에 속하고 조건에 맞는 계좌 이름 — 보고 있는 기간 중 한 번이라도 이쪽 잔액이 있던 계좌 */
  const accountsOf = (match: (account: string) => boolean): string[] => {
    const names = new Set<string>();
    for (const snap of snaps) {
      for (const [account, balance] of snap) {
        if (side === 'asset' ? balance <= 0 : balance >= 0) continue;
        if (match(account)) names.add(account);
      }
    }
    return [...names];
  };

  /** 그래프에서 누른 시점의 전체 내역 창 */
  const detailPanel = (j: number, match: (account: string) => boolean, scopeLabel: string) => {
    const p = axis.points[j];
    if (!p) return null;
    const fromMs = j === 0 ? axis.leadMs : axis.points[j - 1].untilMs;
    const scope = new Set(accountsOf(match));
    const sum = (snap: Map<string, number>) => {
      let t = 0;
      for (const [account, balance] of snap) {
        if (!scope.has(account)) continue;
        if (side === 'asset' ? balance > 0 : balance < 0) t += Math.abs(balance);
      }
      return t;
    };
    return (
      <PeriodDetails
        key={`${j}-${scopeLabel}`}
        userId={userId}
        title={`${mode === 'all' ? p.long : `${year}년 ${p.long}`} 내역`}
        scopeLabel={scopeLabel}
        fromIso={new Date(fromMs).toISOString()}
        toIso={new Date(p.untilMs).toISOString()}
        scope={scope}
        startTotal={sum(snaps[j])}
        endTotal={sum(snaps[j + 1])}
        side={side}
        showYear={mode === 'all'}
        hasPrev={j > 0}
        hasNext={j < axis.points.length - 1 && axis.points[j + 1].started}
        onStep={(d) => setPicked(j + d)}
        onClose={() => setPicked(null)}
        onGo={() => onPick(j + 1)}
        goLabel={mode === 'all' ? '이 해 연간 보기' : '이 달 월간 보기'}
      />
    );
  };

  /** 그래프에서 누른 시점의 현황 창 — 그 달(해) 말 잔액을 묶음별로. 증감은 바로 앞 시점 대비 */
  const statusPanel = (
    j: number,
    keyOf: (account: string) => { key: string; label: string; icon: string },
    match: (account: string) => boolean,
    colorOf: (key: string) => string,
    scopeLabel: string,
    expandable: boolean,
  ) => {
    const p = axis.points[j];
    if (!p) return null;
    if (pickedTx) {
      return (
        <>
          <button type="button" onClick={() => setPickedTx(false)} className="mt-2 flex min-h-[32px] items-center gap-0.5 text-[12px] font-medium text-gray-600 dark:text-gray-300">
            <IconChevronLeft size={14} aria-hidden="true" />
            {p.long} 말 {sideLabel}현황으로
          </button>
          {detailPanel(j, match, scopeLabel)}
        </>
      );
    }
    const cur = snaps[j + 1], prev = snaps[j];
    const sideAmount = (snap: Map<string, number>, account: string) => {
      const b = snap.get(account) ?? 0;
      return (side === 'asset' ? b > 0 : b < 0) ? Math.abs(b) : 0;
    };
    const map = new Map<string, StatusRow>();
    for (const account of new Set([...cur.keys(), ...prev.keys()])) {
      if (!match(account)) continue;
      const a = sideAmount(cur, account), b = sideAmount(prev, account);
      if (a === 0 && b === 0) continue;
      const k = keyOf(account);
      let row = map.get(k.key);
      if (!row) {
        row = { ...k, color: colorOf(k.key), amount: 0, prev: 0, accounts: [] };
        map.set(k.key, row);
      }
      row.amount += a;
      row.prev += b;
      if (a > 0) row.accounts.push({ name: account, amount: a, delta: a - b });
    }
    const all = [...map.values()];
    all.forEach((r) => r.accounts.sort((x, y) => y.amount - x.amount));
    return (
      <PointStatus
        key={`${j}-${scopeLabel}`}
        title={`${mode === 'all' ? p.long : `${year}년 ${p.long}`} 말 ${sideLabel}현황`}
        scopeLabel={scopeLabel}
        deltaLabel={mode === 'all' ? '전년 대비' : '전월 대비'}
        rows={all.filter((r) => r.amount > 0).sort((x, y) => y.amount - x.amount)}
        startTotal={all.reduce((t, r) => t + r.prev, 0)}
        endTotal={all.reduce((t, r) => t + r.amount, 0)}
        side={side}
        hideSmall={hideSmall}
        expandable={expandable}
        hasPrev={j > 0}
        hasNext={j < axis.points.length - 1 && axis.points[j + 1].started}
        onStep={(d) => setPicked(j + d)}
        onClose={() => setPicked(null)}
        onTx={() => setPickedTx(true)}
        txLabel={mode === 'all' ? '이 해 내역 보기' : '이 달 내역 보기'}
        onGo={() => onPick(j + 1)}
        goLabel={mode === 'all' ? '이 해 연간 보기' : '이 달 월간 보기'}
      />
    );
  };
  const seriesColorOf = (key: string) => {
    const i = series.findIndex((x) => x.key === key);
    return i >= 0 && i < TOP ? colorAt(i) : REST_COLOR;
  };

  // ── 자산명 하나만 크게 ──
  if (focused) {
    const focusedAccounts = new Set(accountsOf((a) => assetProductName(a, productByAccount) === focused.key && (!groupFilter || resolver.groupOf(a).key === groupFilter)));
    const color = colorAt(Math.max(0, nameSeries.indexOf(focused)));
    const data = axis.points.map((p, j) => ({ label: p.label, v: focused.vals[j + 1] }));
    const now = focused.vals[sel + 1] ?? 0;
    const d = deltaOf(focused);
    const yearRows = mode === 'all'
      ? axis.points.map((p, j) => ({ long: p.long, v: focused.vals[j + 1] ?? 0, d: (focused.vals[j + 1] ?? 0) - (focused.vals[j] ?? 0) })).reverse()
      : [];
    const peak = Math.max(...yearRows.map((r) => r.v), 1);
    return (
      <section ref={rootRef} className="scroll-mt-56 border-b border-gray-200 pt-3 pb-3 dark:border-gray-700" aria-label={`${focused.label} 추이`}>
        <button
          type="button"
          onClick={() => setFocus(null)}
          className="-ml-1 flex min-h-[36px] items-center gap-0.5 text-[12.5px] text-gray-500 dark:text-gray-400"
        >
          <IconChevronLeft size={15} aria-hidden="true" />
          자산명별
        </button>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className="min-w-0 truncate text-[15px] font-semibold text-gray-900 dark:text-gray-100">{focused.label}</span>
          <span className="shrink-0 text-[12.5px] tabular-nums text-gray-500 dark:text-gray-400">
            <span className="text-[15px] font-semibold text-gray-900 dark:text-gray-100">{won(now)}원</span>
            {d !== null && <span className={`ml-2 ${deltaCls(d)}`}>{signed(d)}</span>}
          </span>
        </div>
        <p className="text-[11px] text-gray-400">
          계좌 {focused.accounts.length}개를 합친 {mode === 'all' ? '각 해 말' : '각 달 말'} 잔액 · 그래프를 누르면 그 {mode === 'all' ? '해' : '달'} 말의 현황
        </p>
        <div className="relative mt-1 h-[180px] text-gray-800 dark:text-gray-100 [&_*:focus]:outline-none">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.07} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} interval={0} padding={{ left: 8, right: 8 }} tick={axisTick} />
              <YAxis width={40} tickLine={false} axisLine={false} tickCount={4} domain={[0, 'auto']} tick={yTick} tickFormatter={(v: number) => shortWon(v)} />
              <Area
                dataKey="v"
                type="monotone"
                stroke={color}
                strokeWidth={2}
                fill={color}
                fillOpacity={0.12}
                isAnimationActive={false}
                activeDot={false}
                dot={(p: { cx?: number; cy?: number; index?: number; value?: number | number[] | null }) => {
                  if (p.cx === undefined || p.cy === undefined || p.value === null || p.value === undefined) return <g key={p.index} />;
                  const on = p.index === sel;
                  return (
                    <circle
                      key={p.index}
                      cx={p.cx}
                      cy={p.cy}
                      r={on ? 4 : 7}
                      stroke={color}
                      strokeWidth={on ? 2 : 0}
                      className={on ? 'fill-[rgb(254,252,247)] dark:fill-gray-900' : 'fill-transparent'}
                    />
                  );
                }}
              />
            </AreaChart>
          </ResponsiveContainer>
          <HitLayer count={axis.points.length} band={false} right={8} picked={picked} enabled={(j) => axis.points[j].started} labelOf={(j) => axis.points[j].long} onPick={setPicked} />
        </div>
        {picked !== null && statusPanel(picked, (a) => ({ key: a, label: a, icon: '' }), (a) => focusedAccounts.has(a), () => color, focused.label, false)}

        {yearRows.length > 0 && (
          <>
            <div className="mt-2 flex items-baseline justify-between text-[11px] text-gray-400">
              <span className="text-[12.5px] font-medium text-gray-800 dark:text-gray-100">연도별 현황</span>
              <span>그 해 동안의 증감</span>
            </div>
            <ul className="mt-1 divide-y divide-gray-100 dark:divide-gray-800">
              {yearRows.map((r) => (
                <li key={r.long} className="flex items-center gap-3 py-2">
                  <span className="w-12 shrink-0 text-[13px] text-gray-700 dark:text-gray-200">{r.long}</span>
                  <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                    <span className="block h-full rounded-full" style={{ width: `${Math.round((r.v / peak) * 100)}%`, backgroundColor: color }} />
                  </span>
                  <span className="w-24 shrink-0 text-right tabular-nums">
                    <span className="block text-[13px] text-gray-900 dark:text-gray-100">{shortWon(r.v)}</span>
                    <span className={`block text-[11px] ${deltaCls(r.d)}`}>{r.d === 0 ? '변동 없음' : signed(r.d)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}

        <div className="mt-2 flex items-baseline justify-between text-[11px] text-gray-400">
          <span className="text-[12.5px] font-medium text-gray-800 dark:text-gray-100">속한 계좌 {focused.accounts.length}개</span>
          <span>{axis.points[sel].long} 말 잔액</span>
        </div>
        <ul className="mt-1 rounded-lg bg-gray-50 px-3 py-1.5 dark:bg-gray-800/60">
          {focused.accounts.map((a) => (
            <li key={a.name} className="flex items-baseline justify-between gap-2 py-1 text-[13px]">
              <span className="min-w-0 truncate text-gray-600 dark:text-gray-300">
                {a.name}
                <span className="ml-1.5 text-[11px] text-gray-400">{a.group}</span>
              </span>
              <span className="shrink-0 tabular-nums text-gray-700 dark:text-gray-200">{won(a.amount)}원</span>
            </li>
          ))}
          {focused.accounts.length === 0 && <li className="py-1 text-[12px] text-gray-400">이 시점에는 잔액이 있는 계좌가 없어요</li>}
        </ul>
      </section>
    );
  }

  // ── 그룹별(쌓은 막대) / 자산명별(꺾은선) ──
  const chartData = axis.points.map((p, j) => {
    const row: Record<string, number | string | null> = { label: p.label };
    top.forEach((s, k) => { row[`s${k}`] = s.vals[j + 1]; });
    if (rest.length > 0) row.rest = p.started ? rest.reduce((t, s) => t + (s.vals[j + 1] ?? 0), 0) : null;
    return row;
  });
  const restColor = REST_COLOR;

  const filterName = groupFilter ? groupSeries.find((g) => g.key === groupFilter)?.label ?? null : null;

  // 현황 목록 — 통계 화면이 자리(listSlot)를 주면 그곳(원형 그래프 아래)에 그림
  const statusList = (
    <div className={listSlot ? 'border-b border-gray-200 pt-3 pb-2 dark:border-gray-700' : ''}>
    <div className="mt-1 flex items-baseline justify-between text-[11px] text-gray-400">
      <span className="text-[12.5px] font-medium text-gray-800 dark:text-gray-100">
        {dim === 'group' ? '그룹별 현황' : `자산명별 현황${filterName ? ` · ${filterName}` : ''}`}
      </span>
      <span>{deltaLabel} · {dim === 'group' ? '누르면 그룹 안 세부 항목' : '누르면 그 자산명만'}</span>
    </div>
    <div className="mt-1.5 flex justify-end">
      <button
        type="button"
        aria-pressed={hideSmall}
        onClick={toggleHideSmall}
        className={`min-h-[30px] rounded-full border px-3 text-[12px] ${hideSmall ? 'border-gray-900 bg-gray-900 font-semibold text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900' : 'border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-300'}`}
      >
        50만원 미만 숨기기
      </button>
    </div>
    <ul className="mt-1 divide-y divide-gray-100 dark:divide-gray-800">
      {series.map((s, k) => {
        const amount = s.vals[sel + 1] ?? 0;
        if (hideSmall && amount < SMALL) return null;
        const pct = total > 0 ? (amount / total) * 100 : 0;
        const d = deltaOf(s);
        const color = k < TOP ? colorAt(k) : restColor;
        const groupsOf = [...new Set(s.accounts.map((a) => a.group))];
        const open = dim === 'group' && openGroup === s.key;
        return (
          <li key={s.key}>
            <button
              type="button"
              onClick={() => {
                // 그룹별: 그 그룹의 세부 항목(계좌)을 줄 아래에 펼침 / 자산명별: 그 자산명만 크게
                if (dim === 'group') { setOpenGroup(open ? null : s.key); return; }
                setFocus(s.key);
                reveal();
              }}
              aria-expanded={dim === 'group' ? open : undefined}
              className="flex min-h-[52px] w-full items-center gap-2.5 px-1 py-2 text-left"
            >
              <span
                className="h-3 w-3 shrink-0 rounded-[4px]"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] text-gray-900 dark:text-gray-100">
                  {s.icon && <span className="mr-1">{s.icon}</span>}
                  {s.label}
                </span>
                <span className="block truncate text-[11px] text-gray-400">
                  {dim === 'group'
                    ? `계좌 ${s.accounts.length}개 · ${pct >= 1 ? Math.round(pct) : pct.toFixed(1)}%`
                    : `계좌 ${s.accounts.length}개${groupsOf.length ? ` · ${groupsOf.join(', ')}` : ''}`}
                </span>
              </span>
              <Spark vals={s.vals.slice(1)} color={color} />
              <span className="w-[76px] shrink-0 text-right tabular-nums">
                <span className="block text-[14px] text-gray-900 dark:text-gray-100">{shortWon(amount)}</span>
                {d !== null && <span className={`block text-[11px] ${deltaCls(d)}`}>{d === 0 ? '변동 없음' : signed(d)}</span>}
              </span>
              <IconChevronRight size={14} className={`shrink-0 text-gray-300 transition-transform dark:text-gray-600 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
            </button>
            {open && (
              <ul className="mb-2 rounded-lg bg-gray-50 px-3 py-1.5 dark:bg-gray-800/60">
                {s.accounts.filter((a) => !hideSmall || a.amount >= SMALL).map((a) => {
                  const ad = accountDelta(a.name);
                  return (
                    <li key={a.name} className="flex items-baseline gap-2 py-1 text-[13px]">
                      <span className="min-w-0 flex-1 truncate text-gray-600 dark:text-gray-300">{a.name}</span>
                      {ad !== null && ad !== 0 && <span className={`shrink-0 text-[11px] tabular-nums ${deltaCls(ad)}`}>{signed(ad)}</span>}
                      <span className="shrink-0 tabular-nums text-gray-700 dark:text-gray-200">{won(a.amount)}원</span>
                    </li>
                  );
                })}
                {hideSmall && s.accounts.some((a) => a.amount < SMALL) && (
                  <li className="py-1 text-[11px] text-gray-400">50만원 미만 {s.accounts.filter((a) => a.amount < SMALL).length}개 숨김</li>
                )}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
    {hideSmall && series.some((s) => (s.vals[sel + 1] ?? 0) < SMALL) && (
      <p className="mt-1 text-[11px] text-gray-400">
        50만원 미만 {series.filter((s) => (s.vals[sel + 1] ?? 0) < SMALL).length}개 숨김 · 합계와 그래프에는 들어 있어요
      </p>
    )}
    {dim === 'name' && (
      <p className="mt-1 text-[11px] text-gray-400">
        자산명은 자산 편집의 “자산명” 칸을 따르고, 비어 있으면 계좌 이름에서 끝의 번호(1호·2호)를 뗀 이름으로 묶어요.
      </p>
    )}
    </div>
  );

  return (
    <section ref={rootRef} className="scroll-mt-56 border-b border-gray-200 pt-3 pb-2 dark:border-gray-700" aria-label={`${sideLabel} 그룹별·자산명별 추이`}>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[12.5px] font-medium text-gray-800 dark:text-gray-100">
          {title} {dim === 'group' ? `${sideLabel}그룹별` : '자산명별'} 추이
        </span>
        <div className="grid shrink-0 grid-cols-2 gap-0.5 rounded-lg bg-gray-100 p-0.5 dark:bg-gray-800" role="tablist" aria-label="묶는 기준">
          {(['group', 'name'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={dim === k}
              onClick={() => { setDim(k); setFocus(null); if (k === 'group') setGroupFilter(null); }}
              className={`min-h-[32px] rounded-md px-3 text-[12px] ${dim === k ? 'bg-white font-semibold text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400'}`}
            >
              {k === 'group' ? '그룹별' : '자산명별'}
            </button>
          ))}
        </div>
      </div>

      {/* 자산명별: 그룹 하나만 골라 보기 (부동산처럼 큰 금액에 가려 작은 자산이 안 보일 때) */}
      {dim === 'name' && (
        <div className="-mx-1 mt-2 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
          {[{ key: null as string | null, label: '전체' }, ...groupSeries.map((g) => ({ key: g.key as string | null, label: g.label }))].map((c) => {
            const on = groupFilter === c.key;
            return (
              <button
                key={c.key ?? 'all'}
                type="button"
                aria-pressed={on}
                onClick={() => setGroupFilter(c.key)}
                className={`min-h-[32px] shrink-0 rounded-full border px-3 text-[12px] ${on ? 'border-gray-900 bg-gray-900 font-semibold text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900' : 'border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-300'}`}
              >
                {c.label}
              </button>
            );
          })}
        </div>
      )}

      {series.length === 0 ? (
        <p className="py-8 text-center text-[12.5px] text-gray-400">이 기간에 잔액이 있는 {sideLabel}이 없어요</p>
      ) : (
        <>
          <p className="mt-1 text-[11px] text-gray-400">
            {dim === 'group'
              ? `${mode === 'all' ? '각 해 말' : '각 달 말'} 잔액을 그룹별로 쌓았어요 · 그래프를 누르면 그 ${mode === 'all' ? '해' : '달'} 말의 현황`
              : `같은 자산명의 계좌를 합친 ${mode === 'all' ? '각 해 말' : '각 달 말'} 잔액을 쌓았어요${series.length > TOP ? ` · 큰 ${TOP}개와 그 외` : ''} · 그래프를 누르면 그 ${mode === 'all' ? '해' : '달'} 말의 현황`}
          </p>
          <div className="relative mt-1 h-[190px] text-gray-800 dark:text-gray-100 [&_*:focus]:outline-none">
            <HitLayer count={axis.points.length} band right={0} picked={picked} enabled={(j) => axis.points[j].started} labelOf={(j) => axis.points[j].long} onPick={setPicked} />
            <ResponsiveContainer width="100%" height="100%">
              {/* 기준·그룹 칩이 바뀌면 그래프를 새로 그림 — 남아 있던 "그 외" 막대가 맨 아래로 쌓이는 것을 막음 (쌓는 순서 = 막대가 처음 그려진 순서) */}
              <BarChart key={`${dim}|${groupFilter ?? ''}|${top.length}|${rest.length > 0}`} data={chartData} margin={{ top: 12, right: 0, bottom: 0, left: 0 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.07} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} interval={0} tick={axisTick} />
                <YAxis width={40} tickLine={false} axisLine={false} tickCount={4} tick={yTick} tickFormatter={(v: number) => shortWon(v)} />
                {[...top.map((_s, k) => ({ dataKey: `s${k}`, color: colorAt(k), id: `s${k}` })), ...(rest.length > 0 ? [{ dataKey: 'rest', color: restColor, id: 'rest' }] : [])].map((b) => (
                  <Bar
                    key={b.id}
                    dataKey={b.dataKey}
                    stackId="a"
                    fill={b.color}
                    isAnimationActive={false}
                  >
                    {chartData.map((_, j) => <Cell key={j} fillOpacity={mode === 'month' && j !== sel ? 0.45 : 1} />)}
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>

          {picked !== null && statusPanel(
            picked,
            (a) => {
              if (dim === 'group') { const g = resolver.groupOf(a); return { key: g.key, label: g.name, icon: g.icon }; }
              const n = assetProductName(a, productByAccount);
              return { key: n, label: n, icon: '' };
            },
            (a) => !groupFilter || dim === 'group' || resolver.groupOf(a).key === groupFilter,
            seriesColorOf,
            dim === 'name' ? (filterName ? `${filterName} · 자산명별` : '자산명별') : '그룹별',
            true,
          )}

          {listSlot ? createPortal(statusList, listSlot) : statusList}
        </>
      )}
    </section>
  );
}

/**
 * 그래프 위에 덮는 누르는 자리 — 누른 가로 위치에서 가장 가까운 시점을 고름.
 * band: 막대 그래프(칸이 같은 너비) / 아니면 선 그래프(첫 점·끝 점이 양 끝에서 8px 안쪽)
 */
function HitLayer({
  count, band, right, picked, enabled, labelOf, onPick,
}: {
  count: number;
  band: boolean;
  /** 그래프 오른쪽 여백(px) */
  right: number;
  picked: number | null;
  enabled: (j: number) => boolean;
  labelOf: (j: number) => string;
  onPick: (j: number) => void;
}) {
  const indexAt = (x: number, w: number) => {
    const raw = band ? Math.floor((x / w) * count) : Math.round(((x - 8) / Math.max(1, w - 16)) * (count - 1));
    return Math.min(count - 1, Math.max(0, raw));
  };
  const frac = picked === null ? 0 : band ? picked / count : count > 1 ? picked / (count - 1) : 0;
  return (
    <div
      // 눈금 글자(왼쪽 40px)를 뺀 그림 영역 전체
      className="absolute inset-y-0 left-10 z-[1] cursor-pointer"
      style={{ right }}
      role="group"
      aria-label="시점을 눌러 그 시점의 현황 보기"
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        const j = indexAt(e.clientX - box.left, box.width);
        if (enabled(j)) onPick(j);
      }}
    >
      {picked !== null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2 bottom-[30px] bg-gray-900/[0.07] dark:bg-white/10"
          style={band
            ? { left: `${frac * 100}%`, width: `${100 / count}%` }
            : { left: `calc(8px + (100% - 16px) * ${frac} - 10px)`, width: 20, borderRadius: 6 }}
        />
      )}
      {/* 화면 낭독기·키보드용: 시점마다 보이지 않는 버튼 */}
      <span className="sr-only">
        {Array.from({ length: count }, (_, j) => enabled(j) && (
          <button key={j} type="button" onClick={(e) => { e.stopPropagation(); onPick(j); }}>{labelOf(j)} 현황 보기</button>
        ))}
      </span>
    </div>
  );
}

interface StatusRow {
  key: string;
  label: string;
  icon: string;
  color: string;
  /** 누른 시점 말 잔액 */
  amount: number;
  /** 바로 앞 시점 말 잔액 */
  prev: number;
  accounts: { name: string; amount: number; delta: number }[];
}

/** 그래프에서 누른 달(해) 말의 현황 — 묶음별 잔액·비중·증감, 누르면 그 안의 계좌 */
function PointStatus({
  title, scopeLabel, deltaLabel, rows: allRows, startTotal, endTotal, side, hideSmall, expandable, hasPrev, hasNext, onStep, onClose, onTx, txLabel, onGo, goLabel,
}: {
  title: string;
  scopeLabel: string;
  deltaLabel: string;
  rows: StatusRow[];
  startTotal: number;
  endTotal: number;
  side: 'asset' | 'debt';
  /** 50만원 미만은 목록에서 숨김 (합계에는 포함) */
  hideSmall: boolean;
  /** 줄을 누르면 그 안의 계좌를 펼칠지 */
  expandable: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  onStep: (d: -1 | 1) => void;
  onClose: () => void;
  onTx: () => void;
  txLabel: string;
  onGo: () => void;
  goLabel: string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const signed = (d: number) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${shortWon(Math.abs(d))}`;
  const cls = (d: number) => {
    if (d === 0) return 'text-gray-400';
    const good = side === 'asset' ? d > 0 : d < 0;
    return good ? 'text-blue-700 dark:text-blue-400' : 'text-red-700 dark:text-red-400';
  };
  const delta = endTotal - startTotal;
  const rows = hideSmall ? allRows.filter((r) => r.amount >= SMALL) : allRows;
  const hiddenRows = allRows.length - rows.length;
  return (
    <div className="mt-2 rounded-xl border border-gray-200 bg-white/70 px-3 py-2.5 dark:border-gray-700 dark:bg-gray-800/60" role="region" aria-label={title}>
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => onStep(-1)} disabled={!hasPrev} aria-label="이전 시점" className="flex h-8 w-7 items-center justify-center text-gray-500 disabled:opacity-25">
          <IconChevronLeft size={16} />
        </button>
        <span className="min-w-0 flex-1 truncate text-center text-[13.5px] font-semibold text-gray-900 dark:text-gray-100">{title}</span>
        <button type="button" onClick={() => onStep(1)} disabled={!hasNext} aria-label="다음 시점" className="flex h-8 w-7 items-center justify-center text-gray-500 disabled:opacity-25">
          <IconChevronRight size={16} />
        </button>
        <button type="button" onClick={onClose} aria-label="현황 닫기" className="flex h-8 w-8 items-center justify-center rounded-full text-gray-400">
          <IconX size={16} />
        </button>
      </div>
      <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 text-[11.5px] text-gray-500 dark:text-gray-400">
        <span className="min-w-0 truncate">{scopeLabel} · {deltaLabel} 증감</span>
        <span className="tabular-nums">
          합계 <span className="font-medium text-gray-800 dark:text-gray-100">{shortWon(endTotal)}</span>
          <span className={`ml-1.5 ${cls(delta)}`}>{delta === 0 ? '변동 없음' : signed(delta)}</span>
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="py-4 text-center text-[12.5px] text-gray-400">{hiddenRows > 0 ? '50만원 이상인 항목이 없어요' : '이 시점에는 잔액이 없어요'}</p>
      ) : (
        <ul className="mt-1.5 divide-y divide-gray-100 dark:divide-gray-700/60">
          {rows.map((r) => {
            const pct = endTotal > 0 ? (r.amount / endTotal) * 100 : 0;
            const d = r.amount - r.prev;
            const isOpen = expandable && open === r.key;
            const body = (
              <>
                <span className="h-3 w-3 shrink-0 rounded-[4px]" style={{ backgroundColor: r.color }} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] text-gray-900 dark:text-gray-100">
                    {r.icon && <span className="mr-1">{r.icon}</span>}
                    {r.label}
                  </span>
                  <span className="block truncate text-[11px] text-gray-400">
                    {expandable ? `계좌 ${r.accounts.length}개 · ` : ''}{pct >= 1 ? Math.round(pct) : pct.toFixed(1)}%
                  </span>
                </span>
                <span className="w-[76px] shrink-0 text-right tabular-nums">
                  <span className="block text-[13.5px] text-gray-900 dark:text-gray-100">{shortWon(r.amount)}</span>
                  <span className={`block text-[11px] ${cls(d)}`}>{d === 0 ? '변동 없음' : signed(d)}</span>
                </span>
              </>
            );
            return (
              <li key={r.key}>
                {expandable ? (
                  <button type="button" onClick={() => setOpen(isOpen ? null : r.key)} aria-expanded={isOpen} className="flex min-h-[48px] w-full items-center gap-2.5 py-1.5 text-left">
                    {body}
                    <IconChevronRight size={14} className={`shrink-0 text-gray-300 transition-transform dark:text-gray-600 ${isOpen ? 'rotate-90' : ''}`} aria-hidden="true" />
                  </button>
                ) : (
                  <div className="flex min-h-[48px] items-center gap-2.5 py-1.5">{body}</div>
                )}
                {isOpen && (
                  <ul className="mb-2 rounded-lg bg-gray-50 px-3 py-1.5 dark:bg-gray-800/60">
                    {r.accounts.filter((a) => !hideSmall || a.amount >= SMALL).map((a) => (
                      <li key={a.name} className="flex items-baseline gap-2 py-1 text-[13px]">
                        <span className="min-w-0 flex-1 truncate text-gray-600 dark:text-gray-300">{a.name}</span>
                        {a.delta !== 0 && <span className={`shrink-0 text-[11px] tabular-nums ${cls(a.delta)}`}>{signed(a.delta)}</span>}
                        <span className="shrink-0 tabular-nums text-gray-700 dark:text-gray-200">{won(a.amount)}원</span>
                      </li>
                    ))}
                    {hideSmall && r.accounts.some((a) => a.amount < SMALL) && (
                      <li className="py-1 text-[11px] text-gray-400">50만원 미만 {r.accounts.filter((a) => a.amount < SMALL).length}개 숨김</li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hiddenRows > 0 && <p className="mt-1 text-[11px] text-gray-400">50만원 미만 {hiddenRows}개 숨김 · 합계에는 들어 있어요</p>}
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <button type="button" onClick={onTx} className="min-h-[36px] rounded-lg bg-gray-100 text-[12.5px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">{txLabel}</button>
        <button type="button" onClick={onGo} className="min-h-[36px] rounded-lg bg-gray-100 text-[12.5px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">{goLabel}</button>
      </div>
    </div>
  );
}

/** 처음에 보여 주는 내역 줄 수 (더 보기로 전부) */
const DETAIL_FIRST = 60;

/** 그래프에서 누른 달(해)의 전체 내역 — 보고 있는 계좌들에 들어오고 나간 거래 */
function PeriodDetails({
  userId, title, scopeLabel, fromIso, toIso, scope, startTotal, endTotal, side, showYear, hasPrev, hasNext, onStep, onClose, onGo, goLabel,
}: {
  userId: string;
  title: string;
  scopeLabel: string;
  fromIso: string;
  toIso: string;
  /** 보고 있는 계좌 이름 */
  scope: Set<string>;
  startTotal: number;
  endTotal: number;
  side: 'asset' | 'debt';
  showYear: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  onStep: (d: -1 | 1) => void;
  onClose: () => void;
  onGo: () => void;
  goLabel: string;
}) {
  const [all, setAll] = useState(false);
  const q = useQuery({
    queryKey: financeKeys.periodTx(userId, fromIso, toIso),
    queryFn: () => fetchPeriodTransactions(userId, fromIso, toIso),
  });
  const scopeKey = [...scope].sort().join('\n');
  const rows = useMemo(() => {
    const list: { r: PeriodTxRow; effect: number; moved: boolean }[] = [];
    for (const r of q.data ?? []) {
      const a = (r.asset ?? '').trim(), b = (r.transfer_asset ?? '').trim();
      const inA = scope.has(a), inB = !!b && scope.has(b);
      if (!inA && !inB) continue;
      const amt = Number(r.amount) || 0;
      // 보고 있는 계좌들의 잔액이 얼마나 움직였는지 (그 안에서 옮긴 이체는 0)
      let effect = 0;
      if (r.transaction_type === '수입') effect = inA ? amt : 0;
      else if (r.transaction_type === '지출') effect = inA ? -amt : 0;
      else if (r.transaction_type === '자산이체') effect = (inB ? amt : 0) - (inA ? amt : 0);
      list.push({ r, effect, moved: r.transaction_type === '자산이체' && inA && inB });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, scopeKey]);
  const delta = endTotal - startTotal;
  const shown = all ? rows : rows.slice(0, DETAIL_FIRST);
  const dateLabel = (iso: string) => {
    const k = toKst(iso);
    const md = `${k.getUTCMonth() + 1}.${String(k.getUTCDate()).padStart(2, '0')}`;
    return showYear ? `${String(k.getUTCFullYear()).slice(2)}.${md}` : md;
  };
  return (
    <div className="mt-2 rounded-xl border border-gray-200 bg-white/70 px-3 py-2.5 dark:border-gray-700 dark:bg-gray-800/60" role="region" aria-label={title}>
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => onStep(-1)} disabled={!hasPrev} aria-label="이전 기간" className="flex h-8 w-7 items-center justify-center text-gray-500 disabled:opacity-25">
          <IconChevronLeft size={16} />
        </button>
        <span className="min-w-0 flex-1 truncate text-center text-[13.5px] font-semibold text-gray-900 dark:text-gray-100">{title}</span>
        <button type="button" onClick={() => onStep(1)} disabled={!hasNext} aria-label="다음 기간" className="flex h-8 w-7 items-center justify-center text-gray-500 disabled:opacity-25">
          <IconChevronRight size={16} />
        </button>
        <button type="button" onClick={onClose} aria-label="내역 닫기" className="flex h-8 w-8 items-center justify-center rounded-full text-gray-400">
          <IconX size={16} />
        </button>
      </div>
      <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 text-[11.5px] text-gray-500 dark:text-gray-400">
        <span className="min-w-0 truncate">{scopeLabel} · 계좌 {scope.size}개{q.data ? ` · ${rows.length}건` : ''}</span>
        <span className="tabular-nums">
          {shortWon(startTotal)} → <span className="font-medium text-gray-800 dark:text-gray-100">{shortWon(endTotal)}</span>
          <span className="ml-1.5">({delta > 0 ? '+' : delta < 0 ? '−' : ''}{shortWon(Math.abs(delta))})</span>
        </span>
      </div>

      {q.isLoading ? (
        <div className="mt-2 space-y-1.5">{[0, 1, 2].map((i) => <div key={i} className="h-9 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />)}</div>
      ) : q.error ? (
        <p className="py-4 text-center text-[12.5px] text-red-600">내역을 불러오지 못했어요</p>
      ) : rows.length === 0 ? (
        <p className="py-4 text-center text-[12.5px] text-gray-400">이 기간에는 거래가 없어요 (잔액 그대로)</p>
      ) : (
        <>
          <ul className="mt-1.5 divide-y divide-gray-100 dark:divide-gray-700/60">
            {shown.map(({ r, effect, moved }) => {
              const transfer = r.transaction_type === '자산이체';
              const main = (r.memo ?? '').trim() || (r.sub_category ?? '').trim() || (r.category ?? '').trim() || r.transaction_type;
              const where = transfer ? `${r.asset ?? ''} → ${r.transfer_asset ?? ''}` : r.asset ?? '';
              const cat = transfer ? '이체' : [r.category, r.sub_category].map((v) => (v ?? '').trim()).filter(Boolean).join(' · ');
              return (
                <li key={r.id} className="flex items-start gap-2 py-1.5">
                  <span className="w-[38px] shrink-0 pt-0.5 text-[11px] tabular-nums text-gray-400">{dateLabel(r.date)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-gray-900 dark:text-gray-100">{main}</span>
                    <span className="block truncate text-[11px] text-gray-400">{[cat, where].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className={`shrink-0 pt-0.5 text-[13px] tabular-nums ${moved || effect === 0 ? 'text-gray-400' : effect > 0 ? 'text-blue-700 dark:text-blue-400' : 'text-red-700 dark:text-red-400'}`}>
                    {moved ? '' : effect > 0 ? '+' : effect < 0 ? '−' : ''}{won(Math.abs(moved ? Number(r.amount) || 0 : effect))}
                  </span>
                </li>
              );
            })}
          </ul>
          {rows.length > shown.length && (
            <button type="button" onClick={() => setAll(true)} className="mt-1 w-full rounded-lg bg-gray-100 py-2 text-[12.5px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">
              나머지 {rows.length - shown.length}건 더 보기
            </button>
          )}
        </>
      )}
      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-gray-400">
        <span>{side === 'asset' ? '＋ 들어온 돈 · − 나간 돈' : '계좌 잔액 기준: − 는 부채가 늘어난 거래'} · 회색은 안에서 옮긴 이체</span>
        <button type="button" onClick={onGo} className="shrink-0 rounded-md px-1.5 py-1 text-[11.5px] font-medium text-gray-600 underline underline-offset-2 dark:text-gray-300">{goLabel}</button>
      </div>
    </div>
  );
}
