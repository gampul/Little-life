'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PhotoViewer, type GalleryPhoto } from '../../components/PhotoGallery';

/**
 * 다이어리 상세 화면의 사진 크게 보기.
 * 본문(.memo-content)은 저장된 HTML 그대로라, 사진을 누르는 것을 여기서 받아 전체 화면 뷰어를 띄운다.
 * 콜라주는 칸에 맞춰 가장자리가 잘려 보이므로, 눌러서 잘리지 않은 원본을 보고 좌우로 넘겨 볼 수 있게 함.
 */

/** 크게 볼 사진 — 링크 안의 사진과 링크 미리보기 카드의 그림은 제외 (누르면 링크로 가야 함) */
function viewableImages(root: Element): HTMLImageElement[] {
  return [...root.querySelectorAll('img')].filter((img) => !img.closest('a, .bookmark-card') && !!(img.currentSrc || img.getAttribute('src')));
}

export function MemoPhotoLightbox({ date }: { /** 글 쓴 날 (YYYY-MM-DD) — 뷰어 위쪽에 표시 */ date: string }) {
  const [photos, setPhotos] = useState<GalleryPhoto[]>([]);
  const [index, setIndex] = useState<number | null>(null);

  useEffect(() => {
    const root = document.querySelector('.memo-content');
    if (!root) return;
    const onClick = (e: Event) => {
      const img = (e.target as Element | null)?.closest?.('img') as HTMLImageElement | null;
      if (!img || !root.contains(img) || img.closest('a, .bookmark-card')) return;
      const list = viewableImages(root);
      const i = list.indexOf(img);
      if (i < 0) return;
      e.preventDefault();
      setPhotos(list.map((el) => ({ url: el.currentSrc || el.src, date, label: '다이어리', kind: 'meal' as const })));
      setIndex(i);
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }, [date]);

  if (index === null || !photos[index]) return null;
  // 하단 메뉴(z-100)·상단 바보다 위에 뜨도록 body 에 그림
  return createPortal(
    <PhotoViewer photos={photos} index={index} onIndexChange={setIndex} onClose={() => setIndex(null)} zClass="z-[300]" />,
    document.body
  );
}
