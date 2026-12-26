'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { IconCheck, IconSearch, IconX } from '@tabler/icons-react';
import { hiddenAssetNames, makeAssetSorter, makeGroupResolver, type AssetCategory, type AssetMapping } from '../../assets/assetGroups';

/**
 * 자산 선택판 — 가계부 거래 입력 폼과 문자 확인 팝업이 함께 씀.
 * 자산 화면과 같은 그룹·같은 순서로 보여 준다.
 */

export interface AssetGroupData {
  categories: AssetCategory[];
  mappings: AssetMapping[];
}

interface Section {
  key: string;
  icon: string;
  title: string;
  items: AssetOption[];
}

/**
 * 선택판에 넣을 자산 목록 — 그룹 순서 → 그룹 안 순서 (자산 화면과 같은 함수).
 * usage 는 최근 사용 기록 (자주 쓰는 자산 구역·기본 자산에 씀).
 */
export function buildAssetOptions(
  assets: { asset_name: string; balance: number; is_debt: boolean }[],
  usage: { asset: string | null; transfer_asset: string | null }[],
  groupData: AssetGroupData,
): AssetOption[] {
  const cnt = new Map<string, number>();
  for (const u of usage) {
    for (const a of [u.asset, u.transfer_asset]) {
      const k = (a || '').trim();
      if (k) cnt.set(k, (cnt.get(k) ?? 0) + 1);
    }
  }
  const info = new Map(assets.map((a) => [a.asset_name.trim(), a]));
  const names = new Set<string>([...info.keys(), ...cnt.keys()]);
  const { groupOf } = makeGroupResolver(groupData.categories, groupData.mappings);
  const hiddenNames = hiddenAssetNames(groupData.mappings);
  const sorter = makeAssetSorter(groupData.mappings);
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
}

/** 가장 자주 쓴 자산 (기록이 없으면 목록 첫 자산) */
export function mostUsedAsset(options: AssetOption[]): AssetOption | null {
  return options.reduce<AssetOption | null>((best, o) => (!best || o.used > best.used ? o : best), null);
}

export interface AssetOption {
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
export function AssetPickerList({ options, current, onPick }: { options: AssetOption[]; current: string; onPick: (name: string) => void }) {
  const [query, setQuery] = useState('');
  const [showStale, setShowStale] = useState(false);
  // 열었을 때 지금 고른 자산이 보이게 — 그룹 구역의 그 칸으로 한 번만 이동
  const currentRef = useRef<HTMLButtonElement>(null);
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (scrolledRef.current || !currentRef.current) return;
    scrolledRef.current = true;
    // scrollIntoView 는 바깥 시트까지 밀 수 있어, 선택판의 스크롤 영역만 직접 옮긴다
    const el = currentRef.current;
    const box = el.closest<HTMLElement>('.overflow-y-auto');
    if (!box) return;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTop = Math.max(0, top - (box.clientHeight - el.offsetHeight) / 2);
  }, [options, current]);
  const q = searchKey(query);

  // 접어 두는 계좌: 자산 화면에서 숨겼거나, 1년간 안 쓰고 잔액 0 (지금 고른 자산은 항상 보임)
  const isStale = (o: AssetOption) => (o.hidden || (o.used === 0 && o.balance === 0)) && o.name !== current;

  const sections = useMemo((): Section[] => {
    const byGroup = (items: AssetOption[], prefix: string) => {
      const list: Section[] = [];
      for (const o of items) {
        let sec = list[list.length - 1];
        if (!sec || sec.key !== prefix + o.groupKey) {
          sec = { key: prefix + o.groupKey, icon: o.groupIcon || (o.isDebt ? '🏦' : '📁'), title: o.groupName, items: [] };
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
      ...(frequent.length > 0 ? [{ key: 'frequent', icon: '⭐', title: '자주 쓰는 자산', items: frequent }] : []),
      ...byGroup(live, 'g-'),
      ...(showStale ? [{ key: 'stale', icon: '🗂️', title: '숨긴·안 쓰는 자산', items: options.filter(isStale) }] : []),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, q, current, showStale]);

  const staleCount = options.filter(isStale).length;
  const frequentHasCurrent = sections.some((sec) => sec.key === 'frequent' && sec.items.some((o) => o.name === current));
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
            <h3 className="mb-1 flex items-center gap-1.5 px-1 text-[12px] font-semibold text-gray-500 dark:text-gray-400">
              <span className="w-4 shrink-0 text-center leading-none" aria-hidden="true">{sec.icon}</span>
              <span className="min-w-0 truncate">{sec.title}</span>
              <span className="font-normal tabular-nums text-gray-400 dark:text-gray-500">{sec.items.length}</span>
            </h3>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            {sec.items.map((o) => {
              const active = current === o.name;
              const dim = (o.hidden || (o.used === 0 && o.balance === 0)) && !active;
              return (
                <button
                  key={o.name}
                  // 자주 쓰는 자산 구역에도 같은 자산이 있으면 그쪽(위쪽)이 먼저 보이므로 이동하지 않음
                  ref={active && sec.key !== 'frequent' && !frequentHasCurrent ? currentRef : undefined}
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
