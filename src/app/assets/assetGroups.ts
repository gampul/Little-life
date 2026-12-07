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
