/** 자산 그룹 자동 분류 규칙 — 자산 화면과 통계(자산·부채)가 함께 씀 */

export interface AssetBalance {
  asset_name: string;
  balance: number;
  is_debt: boolean;
}

export interface AssetCategory {
  id: string;
  name: string;
  type: 'asset' | 'debt';
  sort_order: number;
}

export interface AssetMapping {
  asset_name: string;
  category_id: string | null;
  /** 자산 화면 목록에서 숨김 (합계에는 그대로 포함) */
  is_hidden?: boolean | null;
  /** 그룹 안에서의 순서 (작을수록 위). 정하지 않았으면 null */
  sort_order?: number | null;
  /** 계좌 메모 */
  memo?: string | null;
  /** 자산명 — 상품·종목 이름 등 (계좌 이름과 별개의 참고 정보) */
  product_name?: string | null;
  /** 은행·증권사·카드사 이름 */
  bank_name?: string | null;
  /** 계좌번호 */
  account_number?: string | null;
  /** 합계 반영 여부 (false 면 자산·부채·순자산 합계에서 제외). 정하지 않았으면 반영 */
  include_in_total?: boolean | null;
}

/** 합계에서 뺀 계좌 이름 모음 — 자산 화면·통계·AI 가 같은 규칙을 씀 */
export function excludedFromTotal(mappings: AssetMapping[]): Set<string> {
  return new Set(mappings.filter((m) => m.include_in_total === false).map((m) => m.asset_name));
}

/** 0원 숨기기 — 기기별로 기억 (localStorage) */
export const HIDE_ZERO_KEY = 'little-life:assets-hide-zero';

/** 숨긴 계좌 이름 모음 */
export function hiddenAssetNames(mappings: AssetMapping[]): Set<string> {
  return new Set(mappings.filter((m) => m.is_hidden).map((m) => m.asset_name));
}

/**
 * 그룹 안 계좌 순서 — 순서를 정한 계좌가 먼저(정한 순서대로), 나머지는 금액이 큰 순.
 * 자산 화면과 자산 설정이 같은 규칙을 쓰도록 한곳에 둠.
 */
export function makeAssetSorter(mappings: AssetMapping[]) {
  const orderByName = new Map<string, number>();
  for (const m of mappings) if (typeof m.sort_order === 'number') orderByName.set(m.asset_name, m.sort_order);
  return (a: { asset_name: string; balance: number }, b: { asset_name: string; balance: number }) => {
    const oa = orderByName.get(a.asset_name);
    const ob = orderByName.get(b.asset_name);
    if (oa !== undefined && ob !== undefined && oa !== ob) return oa - ob;
    if (oa !== undefined && ob === undefined) return -1;
    if (oa === undefined && ob !== undefined) return 1;
    return Math.abs(b.balance) - Math.abs(a.balance) || a.asset_name.localeCompare(b.asset_name, 'ko');
  };
}

/** 그룹 설정이 없는 계좌는 이름으로 자동 분류 */
export const AUTO_GROUPS: { key: string; name: string; icon: string; debt: boolean; test: (n: string, a: AssetBalance) => boolean }[] = [
  { key: 'auto-card', name: '카드', icon: '💳', debt: true, test: (n) => /카드/.test(n) },
  { key: 'auto-loan', name: '대출', icon: '🏦', debt: true, test: (n, a) => a.is_debt || /대출|마이너스/.test(n) },
  { key: 'auto-cash', name: '현금·예금', icon: '🪣', debt: false, test: (n) => /은행|통장|예금|적금|청약|cma|토스|현금|cash|제세공과|생활비/i.test(n) },
  { key: 'auto-point', name: '포인트·페이', icon: '🎟️', debt: false, test: (n) => /point|포인트|pay|페이|상품권|payco/i.test(n) },
  { key: 'auto-us', name: '미국', icon: '🗽', debt: false, test: (n) => /미국|s&p|나스닥|nasdaq/i.test(n) },
  { key: 'auto-invest', name: '투자', icon: '📈', debt: false, test: (n) => /etf|tiger|kodex|ace |rise|sol |krx|리츠|금현물|crypto|spec|키움|isa|irp/i.test(n) },
  { key: 'auto-estate', name: '부동산', icon: '🏠', debt: false, test: (n) => /단지|아파트|운정|갈매|\d+동|\d+호/.test(n) },
];
export const AUTO_ETC = { key: 'auto-etc', name: '기타', icon: '📦', debt: false };

export interface ResolvedGroup {
  /** 직접 만든 그룹이면 그 id, 자동 그룹이면 'auto-…' */
  key: string;
  name: string;
  icon: string;
  /** 화면 순서 (작을수록 위) */
  order: number;
  /** asset_categories 에 줄이 있으면 그 id */
  categoryId: string | null;
}

/** 그룹 찾기 도구 — 자산 화면·통계·그룹 설정이 같은 규칙을 쓰도록 한곳에 둠 */
export function makeGroupResolver(categories: AssetCategory[], mappings: AssetMapping[]) {
  const catById = new Map(categories.map((c) => [c.id, c]));
  const catByName = new Map(categories.map((c) => [c.name, c]));
  const mapByName = new Map(mappings.map((m) => [m.asset_name, m.category_id]));
  const iconByName = new Map(AUTO_GROUPS.map((r) => [r.name, r.icon]));
  iconByName.set(AUTO_ETC.name, AUTO_ETC.icon);

  const fromCategory = (c: AssetCategory): ResolvedGroup => ({
    key: c.id, name: c.name, icon: iconByName.get(c.name) ?? '', order: c.sort_order, categoryId: c.id,
  });

  /** 이름만으로 정해지는 자동 그룹 (같은 이름의 그룹 줄이 있으면 그 줄의 순서를 따름) */
  const autoOf = (assetName: string): ResolvedGroup => {
    const idx = AUTO_GROUPS.findIndex((r) => r.test(assetName, { asset_name: assetName, balance: 0, is_debt: /대출/.test(assetName) }));
    const r = idx >= 0 ? AUTO_GROUPS[idx] : AUTO_ETC;
    const same = catByName.get(r.name);
    if (same) return fromCategory(same);
    // 순서를 정하지 않은 자동 그룹은 정한 그룹 뒤에 (카드·대출은 맨 뒤)
    return { key: r.key, name: r.name, icon: r.icon, order: 1000 + (r.debt ? 100 : 0) + (idx >= 0 ? idx : 50), categoryId: null };
  };

  const groupOf = (assetName: string): ResolvedGroup => {
    const cat = catById.get(mapByName.get(assetName) ?? '');
    return cat ? fromCategory(cat) : autoOf(assetName);
  };

  return { groupOf, autoOf, fromCategory };
}

/** 신용카드 계좌 — 이름에 '카드' 가 들어간 계좌. 쓴 돈은 마이너스 잔액(갚을 돈)으로 쌓였다가 결제일에 한 번에 갚음 */
export const isCardAccount = (assetName: string) => /카드/.test(assetName);
/** 카드 결제일 (매월) */
export const CARD_PAYMENT_DAY = 25;
