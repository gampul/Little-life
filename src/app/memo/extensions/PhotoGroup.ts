import { Node, mergeAttributes } from '@tiptap/core';

/**
 * 사진 묶음 — 여러 장을 한 덩어리로 넣고 배치(위아래 / 좌우 넘기기 / 콜라주)를 고른다.
 *
 * 저장 HTML — 상세 화면(dangerouslySetInnerHTML)에서도 JS 없이 CSS(.photo-group, globals.css)만으로 렌더된다.
 *   <div data-type="photo-group" class="photo-group" data-layout="c-left" data-count="3">
 *     <img src="…" width="…" height="…" alt="" loading="lazy">
 *     …
 *   </div>
 * 안의 <img> 는 평범한 img 라서 목록의 대표 사진 찾기, 글쓰기 루틴 자동 체크(본문 <img> 수집)도 그대로 동작한다.
 */

export type PhotoGroupImage = { src: string; width?: number | null; height?: number | null };

/** 배치 종류 — stack: 위아래로 이어서, swipe: 좌우로 넘기기, c-*: 콜라주 */
export type PhotoLayout = 'stack' | 'swipe' | 'c-cols' | 'c-rows' | 'c-left' | 'c-top' | 'c-grid';

export const PHOTO_GROUP_MAX = 5;

export const PHOTO_LAYOUT_LABEL: Record<PhotoLayout, string> = {
  stack: '위아래로',
  swipe: '좌우로 넘기기',
  'c-cols': '나란히',
  'c-rows': '위아래 두 칸',
  'c-left': '왼쪽 크게',
  'c-top': '위쪽 크게',
  'c-grid': '격자',
};

/** 장수별로 고를 수 있는 콜라주 */
export function collageLayoutsFor(count: number): PhotoLayout[] {
  if (count === 2) return ['c-cols', 'c-rows'];
  if (count === 3) return ['c-left', 'c-top', 'c-cols'];
  if (count === 4 || count === 5) return ['c-grid', 'c-left', 'c-top'];
  return [];
}

const ALL_LAYOUTS = Object.keys(PHOTO_LAYOUT_LABEL) as PhotoLayout[];

/** 그 장수에서 쓸 수 없는 배치면 위아래로 */
export function normalizeLayout(layout: string | null | undefined, count: number): PhotoLayout {
  const l = (ALL_LAYOUTS as string[]).includes(layout ?? '') ? (layout as PhotoLayout) : 'stack';
  if (l === 'stack' || l === 'swipe') return l;
  return collageLayoutsFor(count).includes(l) ? l : 'stack';
}

const safeHttpUrl = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
};

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    photoGroup: {
      /** 선택된 사진 묶음의 배치 바꾸기 */
      setPhotoGroupLayout: (layout: PhotoLayout) => ReturnType;
    };
  }
}

const PhotoGroup = Node.create({
  name: 'photoGroup',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      layout: {
        default: 'stack',
        parseHTML: (el) => el.getAttribute('data-layout') || 'stack',
      },
      images: {
        default: [] as PhotoGroupImage[],
        parseHTML: (el) =>
          Array.from(el.querySelectorAll('img'))
            .map((img) => ({
              src: img.getAttribute('src') || '',
              width: Number(img.getAttribute('width')) || null,
              height: Number(img.getAttribute('height')) || null,
            }))
            .filter((i) => i.src),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="photo-group"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const images = ((node.attrs.images ?? []) as PhotoGroupImage[])
      .map((i) => ({ ...i, src: safeHttpUrl(i.src) }))
      .filter((i): i is PhotoGroupImage & { src: string } => !!i.src);
    const layout = normalizeLayout(node.attrs.layout, images.length);
    return [
      'div',
      mergeAttributes(
        // 에디터 전용 속성(contenteditable 등)만 합치고, 아래 값이 최종
        Object.fromEntries(Object.entries(HTMLAttributes).filter(([k]) => !['layout', 'images'].includes(k))),
        { 'data-type': 'photo-group', class: 'photo-group', 'data-layout': layout, 'data-count': String(images.length) }
      ),
      ...images.map((i) => [
        'img',
        {
          src: i.src,
          ...(i.width && i.height ? { width: String(i.width), height: String(i.height) } : {}),
          alt: '',
          loading: 'lazy',
        },
      ]),
    ] as never;
  },

  addCommands() {
    return {
      setPhotoGroupLayout:
        (layout) =>
        ({ commands }) =>
          commands.updateAttributes(this.name, { layout }),
    };
  },
});

export default PhotoGroup;
