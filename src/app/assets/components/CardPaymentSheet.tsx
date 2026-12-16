'use client';

import { useMemo, useState } from 'react';
import { getSupabase } from '../../../lib/supabase';
import { won } from '../../ledger/ledgerUtils';
import { kstDateString } from '../../ledger/components/TransactionForm';
import { CARD_PAYMENT_DAY, isCardAccount, type AssetBalance } from '../assetGroups';

const LAST_SOURCE_KEY = 'little-life:card-pay-source';
/** 출금 계좌 기본값 — 마지막에 쓴 계좌가 없으면 이름이 이걸로 시작하는 계좌 */
const DEFAULT_SOURCE_PREFIX = '우리은행';

interface Props {
  card: AssetBalance;
  balances: AssetBalance[];
  userId: string;
  onClose: () => void;
  onPaid: () => void;
}

/**
 * 카드 결제 — 통장 → 카드 자산이체 한 건으로 그동안 쌓인 카드값을 갚는다.
 * (가계부에 이미 쓰던 "카드정산 결제" 이체와 같은 모양으로 저장)
 */
export function CardPaymentSheet({ card, balances, userId, onClose, onPaid }: Props) {
  const outstanding = Math.max(0, -card.balance);
  const sources = useMemo(
    () => balances.filter((b) => !isCardAccount(b.asset_name) && !b.is_debt && !/대출/.test(b.asset_name)),
    [balances]
  );
  const [amountText, setAmountText] = useState(String(outstanding));
  const [date, setDate] = useState(kstDateString());
  const [source, setSource] = useState(() => {
    let last: string | null = null;
    try { last = localStorage.getItem(LAST_SOURCE_KEY); } catch {}
    return (
      sources.find((s) => s.asset_name === last)?.asset_name ??
      sources.find((s) => s.asset_name.startsWith(DEFAULT_SOURCE_PREFIX))?.asset_name ??
      sources[0]?.asset_name ??
      ''
    );
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = Number(amountText.replace(/[^\d]/g, '')) || 0;
  const remaining = outstanding - amount;

  const submit = async () => {
    const supabase = getSupabase();
    if (!supabase || submitting) return;
    if (amount <= 0) { setError('결제 금액을 입력해 주세요.'); return; }
    if (!source) { setError('출금 계좌를 골라 주세요.'); return; }
    setSubmitting(true);
    setError(null);
    const dateIso = date === kstDateString()
      ? new Date().toISOString()
      : new Date(`${date}T00:00:00+09:00`).toISOString();
    const { error: e } = await supabase.from('transactions').insert({
      user_id: userId,
      date: dateIso,
      amount,
      transaction_type: '자산이체',
      is_transfer: true,
      asset: source,
      transfer_asset: card.asset_name,
      category: '자산이체',
      sub_category: null,
      memo: '카드정산 결제',
      currency: 'KRW',
      source: 'app',
    });
    setSubmitting(false);
    if (e) { setError('결제를 저장하지 못했어요. 다시 시도해 주세요.'); return; }
    try { localStorage.setItem(LAST_SOURCE_KEY, source); } catch {}
    onPaid();
    onClose();
  };

  const field = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-[15px] text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-white';
  const label = 'mb-1 block text-[12px] text-gray-500 dark:text-gray-400';

  return (
    <div className="fixed inset-0 z-[200] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${card.asset_name} 결제`}
        className="w-full max-w-md rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] dark:bg-gray-800 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-[17px] font-semibold text-gray-900 dark:text-white">카드 결제</h2>
        <p className="mt-0.5 text-[13px] text-gray-500 dark:text-gray-400">
          {card.asset_name} · 갚을 돈 {won(outstanding)}원 · 매월 {CARD_PAYMENT_DAY}일 결제
        </p>

        <div className="mt-4 space-y-3">
          <div>
            <label className={label} htmlFor="card-pay-amount">결제 금액</label>
            <div className="relative">
              <input
                id="card-pay-amount"
                inputMode="numeric"
                value={amount ? won(amount) : ''}
                onChange={(e) => setAmountText(e.target.value)}
                placeholder="0"
                className={`${field} pr-9 text-right tabular-nums`}
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[15px] text-gray-500">원</span>
            </div>
            <p className="mt-1 text-[12px] text-gray-500 dark:text-gray-400">
              {remaining === 0
                ? '전액 결제 — 결제 후 카드 잔액 0원'
                : remaining > 0
                  ? `결제 후 남는 카드값 ${won(remaining)}원`
                  : `갚을 돈보다 ${won(-remaining)}원 더 많아요`}
              {amount !== outstanding && outstanding > 0 && (
                <button type="button" onClick={() => setAmountText(String(outstanding))} className="ml-2 underline">
                  전액으로
                </button>
              )}
            </p>
          </div>

          <div>
            <label className={label} htmlFor="card-pay-source">출금 계좌</label>
            <select id="card-pay-source" value={source} onChange={(e) => setSource(e.target.value)} className={field}>
              {sources.length === 0 && <option value="">계좌가 없어요</option>}
              {sources.map((s) => (
                <option key={s.asset_name} value={s.asset_name}>{s.asset_name} ({won(s.balance)}원)</option>
              ))}
            </select>
          </div>

          <div>
            <label className={label} htmlFor="card-pay-date">결제한 날</label>
            <input id="card-pay-date" type="date" value={date} max={kstDateString()} onChange={(e) => setDate(e.target.value)} className={field} />
          </div>
        </div>

        {error && <p role="alert" className="mt-3 text-[13px] text-red-500">{error}</p>}

        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onClose} className="h-11 flex-1 rounded-lg bg-gray-100 text-[15px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">
            취소
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={submitting || amount <= 0 || !source}
            className="h-11 flex-[2] rounded-lg bg-gray-900 text-[15px] font-semibold text-white disabled:opacity-40 dark:bg-gray-100 dark:text-gray-900"
          >
            {submitting ? '저장 중…' : `${won(amount)}원 결제`}
          </button>
        </div>
      </div>
    </div>
  );
}
