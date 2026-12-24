'use client';

import { PHOTO_LAYOUT_LABEL, collageLayoutsFor, type PhotoLayout } from './extensions/PhotoGroup';

interface Props {
  /** 미리보기에 쓸 사진 주소 (올리기 전에는 기기 안의 임시 주소) */
  images: string[];
  /** 지금 배치 (이미 넣은 묶음의 배치를 바꿀 때) */
  current?: PhotoLayout | null;
  onPick: (layout: PhotoLayout) => void;
  onCancel: () => void;
}

/** 사진 여러 장의 배치 고르기 — 이어서 보기(위아래 / 좌우 넘기기) 또는 콜라주 */
export default function PhotoLayoutSheet({ images, current = null, onPick, onCancel }: Props) {
  const count = images.length;
  const collages = collageLayoutsFor(count);

  const option = (layout: PhotoLayout, hint?: string) => {
    const active = current === layout;
    return (
      <button
        key={layout}
        type="button"
        onClick={() => onPick(layout)}
        aria-pressed={active}
        aria-label={`${PHOTO_LAYOUT_LABEL[layout]}${hint ? ` — ${hint}` : ''}`}
        className={`rounded-xl border p-2 text-left ${
          active
            ? 'border-blue-500 ring-2 ring-blue-200 dark:ring-blue-900'
            : 'border-gray-200 hover:border-gray-400 dark:border-gray-600 dark:hover:border-gray-400'
        }`}
      >
        <div className="photo-group photo-group--thumb" data-layout={layout} data-count={count} aria-hidden="true">
          {images.map((src, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={src} alt="" />
          ))}
        </div>
        <div className="mt-1.5 text-[12.5px] font-medium text-gray-900 dark:text-white">{PHOTO_LAYOUT_LABEL[layout]}</div>
        {hint && <div className="text-[11px] leading-snug text-gray-500 dark:text-gray-400">{hint}</div>}
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-[300] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="사진 배치 고르기"
        className="max-h-[88vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] dark:bg-gray-800 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-[17px] font-semibold text-gray-900 dark:text-white">사진 {count}장 배치</h2>
        <p className="mt-0.5 text-[12.5px] text-gray-500 dark:text-gray-400">어떻게 보여 줄지 골라 주세요. 넣은 뒤에도 바꿀 수 있어요.</p>

        <h3 className="mb-1.5 mt-4 text-[12px] font-semibold text-gray-500 dark:text-gray-400">이어서 보기</h3>
        <div className="grid grid-cols-3 gap-2">
          {option('stack', '아래로 내리며 보기')}
          {option('swipe', '옆으로 밀어 보기')}
        </div>

        {collages.length > 0 && (
          <>
            <h3 className="mb-1.5 mt-4 text-[12px] font-semibold text-gray-500 dark:text-gray-400">콜라주 (한 장처럼 모아 보기)</h3>
            <div className="grid grid-cols-3 gap-2">{collages.map((l) => option(l))}</div>
            <p className="mt-2 text-[11px] text-gray-400">콜라주는 칸에 맞게 사진 가장자리가 잘려 보여요. 첫 번째로 고른 사진이 큰 칸에 들어가요.</p>
          </>
        )}

        <button
          type="button"
          onClick={onCancel}
          className="mt-4 h-11 w-full rounded-lg bg-gray-100 text-[15px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200"
        >
          취소
        </button>
      </div>
    </div>
  );
}
