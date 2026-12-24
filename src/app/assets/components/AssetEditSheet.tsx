'use client';

import { useMemo, useState } from 'react';
import { getSupabase } from '../../../lib/supabase';
import { won } from '../../ledger/ledgerUtils';
import type { AssetBalance, AssetMapping } from '../assetGroups';

interface Props {
  asset: AssetBalance;
  /** 이 계좌의 지금 설정 (없으면 기본값) */
  mapping: AssetMapping | null;
  /** 다른 계좌 이름들 — 같은 이름으로 바꾸는 것을 미리 막음 */
  otherNames: string[];
  userId: string;
  onClose: () => void;
  /** 저장이 끝났을 때 (바뀐 뒤의 계좌 이름) */
  onSaved: (name: string) => void;
}

/** "1,234" · "-1,234" · "−1234" → 숫자. 비었거나 숫자가 아니면 null */
function parseAmount(text: string): number | null {
  const t = text.replace(/[,\s원]/g, '').replace(/[−–]/g, '-');
  if (!/^-?\d+$/.test(t)) return null;
  return Number(t);
}

/**
 * 계좌 편집 — 이름 · 자산명 · 은행명 · 계좌번호 · 메모 · 금액(잔액) · 합계 반영 · 숨기기.
 * - 이름: 이 계좌의 모든 거래(출금·입금)에 한 번에 반영 (rename_asset)
 * - 금액: 입력한 잔액과의 차액만큼 '잔액수정' 거래 1건을 지금 시각으로 등록 (지우면 되돌아감)
 * - 합계 반영을 끄면 자산 화면·통계·AI 의 자산/부채/순자산에서 빠짐
 */
export function AssetEditSheet({ asset, mapping, otherNames, userId, onClose, onSaved }: Props) {
  const supabase = getSupabase();
  const [name, setName] = useState(asset.asset_name);
  const [memo, setMemo] = useState(mapping?.memo ?? '');
  const [productName, setProductName] = useState(mapping?.product_name ?? '');
  const [bankName, setBankName] = useState(mapping?.bank_name ?? '');
  const [accountNumber, setAccountNumber] = useState(mapping?.account_number ?? '');
  const [balanceText, setBalanceText] = useState(String(Math.round(asset.balance)));
  const [includeInTotal, setIncludeInTotal] = useState(mapping?.include_in_total !== false);
  const [hidden, setHidden] = useState(!!mapping?.is_hidden);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const newName = name.trim();
  const newBalance = parseAmount(balanceText);
  const diff = newBalance === null ? 0 : newBalance - Math.round(asset.balance);
  const nameChanged = newName !== asset.asset_name;
  const nameTaken = nameChanged && otherNames.includes(newName);
  const settingsChanged =
    (memo.trim() || null) !== (mapping?.memo?.trim() || null) ||
    (productName.trim() || null) !== (mapping?.product_name?.trim() || null) ||
    (bankName.trim() || null) !== (mapping?.bank_name?.trim() || null) ||
    (accountNumber.trim() || null) !== (mapping?.account_number?.trim() || null) ||
    includeInTotal !== (mapping?.include_in_total !== false) ||
    hidden !== !!mapping?.is_hidden;
  const dirty = nameChanged || settingsChanged || diff !== 0;
  const valid = newName.length > 0 && !nameTaken && newBalance !== null;

  const balanceDisplay = useMemo(() => {
    const n = parseAmount(balanceText);
    if (n === null) return balanceText;
    return `${n < 0 ? '-' : ''}${won(Math.abs(n))}`;
  }, [balanceText]);

  const save = async () => {
    if (!supabase || saving || !valid) return;
    if (!dirty) { onClose(); return; }
    setSaving(true);
    setError(null);
    let currentName = asset.asset_name;
    let changed = false;
    const fail = (msg: string) => {
      setSaving(false);
      setError(changed ? `${msg} 앞서 바꾼 내용은 저장됐어요.` : msg);
      // 일부만 저장된 경우에도 화면이 새 값을 받도록
      if (changed) onSaved(currentName);
    };

    // 1) 이름 — 거래 전체에 반영
    if (nameChanged) {
      const { error: e } = await supabase.rpc('rename_asset', { p_old: asset.asset_name, p_new: newName });
      if (e) {
        return fail(e.code === '23505' || /asset_exists/.test(e.message ?? '')
          ? '같은 이름의 계좌가 이미 있어요. 다른 이름을 써 주세요.'
          : '이름을 바꾸지 못했어요. 다시 시도해 주세요.');
      }
      currentName = newName;
      changed = true;
    }

    // 2) 자산명 · 은행명 · 계좌번호 · 메모 · 합계 반영 · 숨기기
    if (settingsChanged) {
      const { error: e } = await supabase
        .from('asset_category_mappings')
        .upsert(
          {
            user_id: userId,
            asset_name: currentName,
            product_name: productName.trim() || null,
            bank_name: bankName.trim() || null,
            account_number: accountNumber.trim() || null,
            memo: memo.trim() || null,
            include_in_total: includeInTotal,
            is_hidden: hidden,
          },
          { onConflict: 'user_id,asset_name' }
        );
      if (e) return fail('자산명·은행명·계좌번호·메모·합계 반영 설정을 저장하지 못했어요.');
      changed = true;
    }

    // 3) 금액 — 차액만큼 잔액수정 거래 등록 (늘면 수입, 줄면 지출)
    if (diff !== 0) {
      const { error: e } = await supabase.from('transactions').insert({
        user_id: userId,
        date: new Date().toISOString(),
        amount: Math.abs(diff),
        transaction_type: diff > 0 ? '수입' : '지출',
        is_transfer: false,
        asset: currentName,
        transfer_asset: null,
        category: '잔액수정',
        sub_category: null,
        memo: `잔액수정 ${won(asset.balance)}원 → ${won(newBalance!)}원`,
        currency: 'KRW',
        source: 'app',
      });
      if (e) return fail('금액을 고치지 못했어요.');
      changed = true;
    }

    setSaving(false);
    onSaved(currentName);
    onClose();
  };

  const field = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-[15px] text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-white';
  const label = 'mb-1 block text-[12px] text-gray-500 dark:text-gray-400';
  const hint = 'mt-1 text-[12px] text-gray-500 dark:text-gray-400';

  const Switch = ({ on, onChange, title, desc }: { on: boolean; onChange: (v: boolean) => void; title: string; desc: string }) => (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={title}
      onClick={() => onChange(!on)}
      className="flex w-full items-center gap-3 rounded-lg bg-gray-50 px-3 py-2.5 text-left dark:bg-gray-700"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] text-gray-900 dark:text-white">{title}</span>
        <span className="block text-[11.5px] text-gray-500 dark:text-gray-400">{desc}</span>
      </span>
      <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-gray-900 dark:bg-gray-100' : 'bg-gray-300 dark:bg-gray-500'}`} aria-hidden="true">
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all dark:bg-gray-800 ${on ? 'left-[22px]' : 'left-0.5'}`} />
      </span>
    </button>
  );

  return (
    <div className="fixed inset-0 z-[200] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${asset.asset_name} 편집`}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] dark:bg-gray-800 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-[17px] font-semibold text-gray-900 dark:text-white">계좌 편집</h2>
        <p className="mt-0.5 truncate text-[13px] text-gray-500 dark:text-gray-400">{asset.asset_name}</p>

        <div className="mt-4 space-y-3">
          <div>
            <label className={label} htmlFor="asset-edit-name">이름</label>
            <input id="asset-edit-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={field} />
            {nameTaken ? (
              <p className="mt-1 text-[12px] text-red-500">같은 이름의 계좌가 이미 있어요.</p>
            ) : nameChanged && newName ? (
              <p className={hint}>이 계좌의 지난 거래 전체에 새 이름이 반영돼요.</p>
            ) : null}
          </div>

          <div>
            <label className={label} htmlFor="asset-edit-product">자산명</label>
            <input
              id="asset-edit-product"
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              maxLength={80}
              placeholder="상품·종목 이름 (예: 주거래 우대 통장)"
              autoComplete="off"
              className={field}
            />
          </div>

          <div className="grid grid-cols-5 gap-2">
            <div className="col-span-2">
              <label className={label} htmlFor="asset-edit-bank">은행명</label>
              <input
                id="asset-edit-bank"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                maxLength={30}
                placeholder="우리은행"
                autoComplete="off"
                className={field}
              />
            </div>
            <div className="col-span-3">
              <label className={label} htmlFor="asset-edit-account">계좌번호</label>
              <input
                id="asset-edit-account"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                maxLength={40}
                inputMode="text"
                placeholder="1002-000-000000"
                autoComplete="off"
                className={`${field} tabular-nums`}
              />
            </div>
          </div>

          <div>
            <label className={label} htmlFor="asset-edit-memo">메모</label>
            <textarea
              id="asset-edit-memo"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              rows={2}
              maxLength={300}
              placeholder="용도, 만기일 등"
              className={`${field} resize-none`}
            />
          </div>

          <div>
            <label className={label} htmlFor="asset-edit-balance">금액 (지금 잔액)</label>
            <div className="relative">
              <input
                id="asset-edit-balance"
                inputMode="text"
                value={balanceDisplay}
                onChange={(e) => setBalanceText(e.target.value)}
                placeholder="0"
                className={`${field} pr-9 text-right tabular-nums`}
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[15px] text-gray-500">원</span>
            </div>
            <p className={newBalance === null ? 'mt-1 text-[12px] text-red-500' : hint}>
              {newBalance === null
                ? '숫자로 적어 주세요. 빚은 앞에 - 를 붙여요.'
                : diff === 0
                  ? '실제 잔액과 다르면 고쳐 주세요. 차액이 잔액수정 거래로 등록돼요.'
                  : `차액 ${diff > 0 ? '+' : '-'}${won(Math.abs(diff))}원이 오늘 날짜 '잔액수정' ${diff > 0 ? '수입' : '지출'}으로 등록돼요.`}
            </p>
          </div>

          <Switch
            on={includeInTotal}
            onChange={setIncludeInTotal}
            title="합계에 반영"
            desc="끄면 자산·부채·합계와 통계, AI 분석의 순자산에서 빠져요."
          />
          <Switch
            on={hidden}
            onChange={setHidden}
            title="자산 화면에서 숨기기"
            desc="목록에서만 안 보여요. 자산 설정에서 다시 켤 수 있어요."
          />
        </div>

        {error && <p role="alert" className="mt-3 text-[13px] text-red-500">{error}</p>}

        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onClose} className="h-11 flex-1 rounded-lg bg-gray-100 text-[15px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">
            취소
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || !valid || !dirty}
            className="h-11 flex-[2] rounded-lg bg-gray-900 text-[15px] font-semibold text-white disabled:opacity-40 dark:bg-gray-100 dark:text-gray-900"
          >
            {saving ? '저장 중…' : '저장'}
          </button>
        </div>
      </div>
    </div>
  );
}
