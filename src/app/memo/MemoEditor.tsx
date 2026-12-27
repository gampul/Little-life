'use client';

import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useEditor, useEditorState, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { TextStyle, Color } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import { NodeSelection } from '@tiptap/pm/state';
import Bookmark from './extensions/Bookmark';
import PhotoGroup, { PHOTO_GROUP_MAX, PHOTO_LAYOUT_LABEL, normalizeLayout, type PhotoGroupImage, type PhotoLayout } from './extensions/PhotoGroup';
import PhotoLayoutSheet from './PhotoLayoutSheet';
import OnThisDay from './OnThisDay';
import { getSupabase } from '../../lib/supabase';

/** 줄인 뒤에도 이보다 크면 올리지 않음 (원본이 커도 줄이면 대부분 수백 KB) */
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
/** 한 번에 첨부할 수 있는 최대 장수 */
const MAX_IMAGES_PER_UPLOAD = PHOTO_GROUP_MAX;
/** 동시에 올리는 장수 */
const UPLOAD_CONCURRENCY = 3;
const MAX_IMAGE_EDGE = 1600;

/** 글자색·형광펜 — 값은 globals.css 의 CSS 변수(라이트/다크 각각 정의)라서 테마가 바뀌어도 읽힘 */
const TEXT_COLORS: { label: string; value: string | null }[] = [
  { label: '기본', value: null },
  { label: '회색', value: 'var(--tc-gray)' },
  { label: '빨강', value: 'var(--tc-red)' },
  { label: '주황', value: 'var(--tc-orange)' },
  { label: '노랑', value: 'var(--tc-yellow)' },
  { label: '초록', value: 'var(--tc-green)' },
  { label: '파랑', value: 'var(--tc-blue)' },
  { label: '보라', value: 'var(--tc-purple)' },
  { label: '분홍', value: 'var(--tc-pink)' },
];
const HIGHLIGHT_COLORS: { label: string; value: string | null }[] = [
  { label: '없음', value: null },
  { label: '노랑', value: 'var(--hl-yellow)' },
  { label: '초록', value: 'var(--hl-green)' },
  { label: '파랑', value: 'var(--hl-blue)' },
  { label: '분홍', value: 'var(--hl-pink)' },
  { label: '주황', value: 'var(--hl-orange)' },
  { label: '보라', value: 'var(--hl-purple)' },
  { label: '회색', value: 'var(--hl-gray)' },
];

type LinkPreview = { title?: string | null; description?: string | null; image?: string | null; site?: string | null; error?: string };

type PreparedUpload = {
  blob: Blob;
  extension: string;
  contentType: string;
  width: number;
  height: number;
};

/** 업로드 전 긴 변 ≤1600px + webp(0.8). 실패 시 원본 폴백. */
async function prepareImageForUpload(file: File): Promise<PreparedUpload> {
  const readSize = async (): Promise<{ width: number; height: number }> => {
    try {
      const bmp = await createImageBitmap(file);
      const size = { width: bmp.width, height: bmp.height };
      bmp.close();
      return size;
    } catch {
      return { width: 0, height: 0 };
    }
  };

  try {
    const bitmap = await createImageBitmap(file);
    let width = bitmap.width;
    let height = bitmap.height;
    const longest = Math.max(width, height);
    if (longest > MAX_IMAGE_EDGE) {
      const scale = MAX_IMAGE_EDGE / longest;
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      throw new Error('canvas unsupported');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const webpBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.8);
    });
    if (!webpBlob || webpBlob.size === 0) {
      throw new Error('webp encode failed');
    }

    return {
      blob: webpBlob,
      extension: 'webp',
      contentType: 'image/webp',
      width,
      height,
    };
  } catch {
    const size = await readSize();
    const extension = file.name.split('.').pop() || 'jpg';
    return {
      blob: file,
      extension,
      contentType: file.type || 'image/jpeg',
      width: size.width,
      height: size.height,
    };
  }
}

export interface MemoEditorCategory {
  id: string;
  name: string;
  parent_id?: string | null;
}

export interface MemoEditorProps {
  title: string;
  content: string;
  onTitleChange: (title: string) => void;
  onContentChange: (content: string) => void;
  categories: MemoEditorCategory[];
  selectedCategoryId: string | null;
  onCategoryChange: (id: string | null) => void;
  /** 작성일자 (YYYY-MM-DD). 새 글은 오늘, 편집은 원본 날짜 — 목록 정렬·표시에 쓰이는 created_at */
  createdDate?: string;
  onCreatedDateChange?: (date: string) => void;
  /** 중요공지(고정) — Diary 첫 화면의 📌 중요공지 탭에 노출 */
  isPinned?: boolean;
  onPinnedChange?: (v: boolean) => void;
  onSave: () => void;
  onCancel: () => void;
  isSaving: boolean;
  message: string;
  isEditing: boolean;
  /** 편집 대상이 바뀔 때 에디터 본문 리셋용 */
  contentKey: string | null;
}

function ToolbarDivider() {
  return (
    <div
      // 버튼을 격자에 빈틈없이 놓으므로 구분선은 그리지 않음 (묶음 구분은 role="group" 으로 유지)
      className="hidden"
      aria-hidden
    />
  );
}

function ToolbarGroup({ children, label }: { children: ReactNode; label: string }) {
  return (
    // 묶음 상자를 없애고(contents) 버튼이 바로 격자에 놓이게 함
    <div className="contents" role="group" aria-label={label}>
      {children}
    </div>
  );
}

function toolBtnClass(active: boolean) {
  return `w-full h-10 flex items-center justify-center rounded-lg text-sm font-medium transition-colors ${
    active
      ? 'bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400 ring-1 ring-blue-200 dark:ring-blue-800'
      : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800'
  }`;
}

export default function MemoEditor({
  title,
  content,
  onTitleChange,
  onContentChange,
  categories,
  selectedCategoryId,
  onCategoryChange,
  createdDate,
  onCreatedDateChange,
  isPinned = false,
  onPinnedChange,
  onSave,
  onCancel,
  isSaving,
  message,
  isEditing,
  contentKey,
}: MemoEditorProps) {
  const supabase = getSupabase();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bottomBarRef = useRef<HTMLDivElement>(null);
  // 화면 키보드가 가린 높이(px). 모바일은 키보드가 화면 위에 덮이기만 해서 아래 고정 바가 그 밑에 깔림
  // → 보이는 영역(visualViewport) 기준으로 그만큼 바를 위로 올린다
  const [keyboardInset, setKeyboardInset] = useState(0);
  // 키보드가 떠 있는 동안에는 글 보이는 자리가 좁으므로 도구 상자를 접어 두고 오른쪽 버튼으로 펼침
  // (직접 접을 때까지 펼친 상태 유지 — 서식을 연달아 쓸 때 매번 열지 않게)
  const [kbToolsOpen, setKbToolsOpen] = useState(false);
  const keyboardUp = keyboardInset > 0;
  const showBottomBar = !keyboardUp || kbToolsOpen;
  const [isUploading, setIsUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  // 여러 장을 골랐을 때 — 배치를 고를 때까지 올리지 않고 기다림 (previews 는 기기 안 임시 주소)
  const [pendingPhotos, setPendingPhotos] = useState<{ files: File[]; previews: string[]; skipped: number } | null>(null);
  // 이미 넣은 사진 묶음의 배치 바꾸기
  const [relayout, setRelayout] = useState<{ images: string[]; current: PhotoLayout } | null>(null);
  const [isBookmarkLoading, setIsBookmarkLoading] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        // StarterKit v3 에 포함된 underline/link 는 아래에서 별도 설정하므로 중복 등록 방지
        underline: false,
        link: false,
      }),
      Underline,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: {
          class:
            'text-blue-600 dark:text-blue-400 underline cursor-pointer hover:text-blue-700',
        },
      }),
      Image.configure({
        HTMLAttributes: {
          class: 'max-w-full h-auto rounded my-2',
        },
      }),
      Placeholder.configure({
        placeholder: '본문을 입력하세요...',
      }),
      TaskList,
      TaskItem.configure({
        nested: true,
        HTMLAttributes: {
          class: 'flex items-start gap-2',
        },
      }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Bookmark,
      PhotoGroup,
    ],
    content: content || '',
    onUpdate: ({ editor: ed }) => {
      onContentChange(ed.getHTML());
    },
    editorProps: {
      // 북마크 카드는 <a> 라서 에디터 안에서 누르면 새 탭이 열림 → 편집 중엔 선택만 되게
      handleDOMEvents: {
        click: (_view, event) => {
          if ((event.target as HTMLElement | null)?.closest?.('a.bookmark-card')) event.preventDefault();
          return false;
        },
      },
      attributes: {
        class:
          'prose prose-sm dark:prose-invert max-w-none focus:outline-none bg-transparent text-gray-800 dark:text-gray-200',
      },
    },
    immediatelyRender: false,
  });

  // v3 useEditor 는 기본적으로 트랜잭션마다 리렌더하지 않음 → 툴바 상태는 useEditorState 로 구독
  const tb = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            canUndo: e.can().undo(),
            canRedo: e.can().redo(),
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            underline: e.isActive('underline'),
            h1: e.isActive('heading', { level: 1 }),
            h2: e.isActive('heading', { level: 2 }),
            h3: e.isActive('heading', { level: 3 }),
            bulletList: e.isActive('bulletList'),
            taskList: e.isActive('taskList'),
            blockquote: e.isActive('blockquote'),
            codeBlock: e.isActive('codeBlock'),
            link: e.isActive('link'),
            color: (e.getAttributes('textStyle').color as string | undefined) ?? null,
            highlight: (e.getAttributes('highlight').color as string | undefined) ?? null,
            // 사진 묶음을 골랐을 때만 — 배치 바꾸기 줄 표시용
            photoGroup: e.isActive('photoGroup')
              ? (JSON.stringify(e.getAttributes('photoGroup')) as string)
              : null,
          }
        : null,
  });

  useEffect(() => {
    if (!editor) return;
    const current = editor.getHTML();
    const next = content || '';
    if (current !== next) {
      editor.commands.setContent(next);
    }
    // contentKey 변경(새 글/다른 글 편집) 시에만 동기화
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, contentKey]);

  useEffect(() => {
    if (editor) {
      setTimeout(() => editor.commands.focus('end'), 100);
    }
  }, [editor]);

  // 키보드 높이 따라가기 — 키보드가 뜨거나 화면이 밀릴 때마다 다시 계산
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const hidden = window.innerHeight - vv.height - vv.offsetTop;
      // 주소창이 접히는 정도의 작은 차이나 확대(핀치 줌) 중에는 움직이지 않음
      setKeyboardInset(hidden > 80 && vv.scale <= 1.01 ? Math.round(hidden) : 0);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);

  // 키보드가 떠 있을 때 글 쓰는 위치(커서)가 올라온 도구 막대 뒤로 숨지 않게 화면을 밀어 줌
  useEffect(() => {
    if (!editor || keyboardInset === 0) return;
    const ensureCaretVisible = () => {
      const vv = window.visualViewport;
      if (!vv || !editor.isFocused) return;
      const caret = editor.view.coordsAtPos(editor.state.selection.head);
      // 접혀 있으면(막대 숨김) 오른쪽 버튼 높이만큼만 비워 둠
      const barHeight = bottomBarRef.current?.offsetHeight || 60;
      const limit = vv.offsetTop + vv.height - barHeight - 12;
      if (caret.bottom <= limit) return;
      // 글쓰기 창은 화면을 덮는 스크롤 상자 안에 있으므로 그 상자를 밀어 올림 (없으면 창 전체)
      let scroller: HTMLElement | null = editor.view.dom.parentElement;
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      (scroller ?? window).scrollBy({ top: caret.bottom - limit });
    };
    const t = setTimeout(ensureCaretVisible, 50);
    editor.on('selectionUpdate', ensureCaretVisible);
    return () => {
      clearTimeout(t);
      editor.off('selectionUpdate', ensureCaretVisible);
    };
  }, [editor, keyboardInset, kbToolsOpen]);

  const flashUpload = (text: string, ms = 3000) => {
    setUploadMessage(text);
    setTimeout(() => setUploadMessage((cur) => (cur === text ? '' : cur)), ms);
  };

  /**
   * 본문에 블록을 넣는다. 뒤에 빈 문단을 함께 넣어 커서가 그리로 가게 한다.
   * (사진은 넣고 나면 그 사진이 '선택된' 상태가 되어, 이어서 넣는 사진이 앞 사진을 덮어쓰던 문제 방지.
   *  이미 사진·카드가 선택돼 있으면 덮어쓰지 않고 그 뒤에 넣는다)
   */
  const insertBlocks = (nodes: Record<string, unknown>[]) => {
    if (!editor) return;
    const content = [...nodes, { type: 'paragraph' }];
    const { selection } = editor.state;
    if (selection instanceof NodeSelection) editor.chain().focus().insertContentAt(selection.to, content).run();
    else editor.chain().focus().insertContent(content).run();
  };

  /** 줄이기 → 올리기 (동시에 몇 장씩, 고른 순서 유지) → 본문에 한 번에 넣기. layout 이 있으면 사진 묶음으로 */
  const uploadAndInsert = async (files: File[], layout: PhotoLayout | null, skippedByCount: number) => {
    if (!supabase || !editor || files.length === 0) return;
    setIsUploading(true);
    const total = files.length;
    const results: (PhotoGroupImage | null)[] = new Array(total).fill(null);
    let finished = 0;
    let bucketMissing = false;
    const progress = () =>
      setUploadMessage(total > 1 ? `📷 이미지 업로드 중... (${finished}/${total})` : '📷 이미지 업로드 중...');
    progress();

    const uploadOne = async (i: number) => {
      try {
        const prepared = await prepareImageForUpload(files[i]);
        if (prepared.blob.size > MAX_IMAGE_SIZE) throw new Error('too-large');
        const fileName = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${prepared.extension}`;
        const { error } = await supabase.storage
          .from('diary-images')
          .upload(fileName, prepared.blob, { cacheControl: '3600', upsert: false, contentType: prepared.contentType });
        if (error) throw error;
        const { data: urlData } = supabase.storage.from('diary-images').getPublicUrl(fileName);
        results[i] = {
          src: urlData.publicUrl,
          width: prepared.width > 0 ? prepared.width : null,
          height: prepared.height > 0 ? prepared.height : null,
        };
      } catch (err: unknown) {
        if (err instanceof Error && err.message.includes('bucket')) bucketMissing = true;
      } finally {
        finished += 1;
        progress();
      }
    };

    try {
      let next = 0;
      const worker = async () => {
        while (next < total && !bucketMissing) {
          const i = next;
          next += 1;
          await uploadOne(i);
        }
      };
      await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, total) }, worker));

      const ok = results.filter((r): r is PhotoGroupImage => !!r);
      const failed = total - ok.length;
      if (ok.length === 0) {
        flashUpload(
          bucketMissing
            ? '❌ Storage 버킷이 없습니다. Supabase에서 diary-images 버킷을 생성해주세요.'
            : '❌ 이미지 업로드에 실패했습니다.',
          5000
        );
        return;
      }

      if (layout && ok.length >= 2) {
        insertBlocks([{ type: 'photoGroup', attrs: { layout: normalizeLayout(layout, ok.length), images: ok } }]);
      } else {
        insertBlocks(
          ok.map((img) => ({
            type: 'image',
            attrs: { src: img.src, ...(img.width && img.height ? { width: img.width, height: img.height } : {}) },
          }))
        );
      }

      let text =
        failed === 0
          ? total > 1
            ? `✅ 이미지 ${ok.length}장이 추가되었습니다!`
            : '✅ 이미지가 추가되었습니다!'
          : `⚠️ ${ok.length}장 추가, ${failed}장 실패했습니다.`;
      if (skippedByCount > 0) text += ` (한 번에 ${MAX_IMAGES_PER_UPLOAD}장까지라 ${skippedByCount}장은 제외됨)`;
      flashUpload(text, skippedByCount > 0 || failed > 0 ? 5000 : 2000);
    } finally {
      setIsUploading(false);
    }
  };

  /** 사진 고르기 — 1장이면 바로 넣고, 여러 장(최대 5장)이면 배치를 먼저 고름 */
  const handleImageUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (picked.length === 0 || !supabase || !editor) return;

    const images = picked.filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) {
      flashUpload('❌ 이미지 파일만 업로드 가능합니다.');
      return;
    }
    const files = images.slice(0, MAX_IMAGES_PER_UPLOAD);
    const skipped = picked.length - files.length;

    if (files.length === 1) {
      void uploadAndInsert(files, null, skipped);
      return;
    }
    setPendingPhotos({ files, previews: files.map((f) => URL.createObjectURL(f)), skipped });
  };

  const closePendingPhotos = () => {
    setPendingPhotos((cur) => {
      cur?.previews.forEach((u) => URL.revokeObjectURL(u));
      return null;
    });
  };

  /** 🔖 링크 북마크 카드 — URL 을 받아 제목·설명·썸네일을 가져와 카드로 삽입 */
  const handleInsertBookmark = async () => {
    if (!editor || isBookmarkLoading) return;
    const input = prompt('북마크할 링크 URL을 입력하세요:', 'https://');
    if (!input) return;
    let href = input.trim();
    if (!/^https?:\/\//i.test(href)) href = `https://${href}`;
    try {
      const u = new URL(href);
      if (!u.hostname.includes('.')) throw new Error();
      href = u.toString();
    } catch {
      setUploadMessage('❌ 올바른 링크가 아닙니다.');
      setTimeout(() => setUploadMessage(''), 3000);
      return;
    }

    setIsBookmarkLoading(true);
    setUploadMessage('🔖 링크 정보를 불러오는 중...');
    let preview: LinkPreview = {};
    try {
      const res = await fetch(`/api/link-preview?url=${encodeURIComponent(href)}`);
      preview = (await res.json()) as LinkPreview;
      if (!res.ok) throw new Error(preview.error || '미리보기 실패');
    } catch {
      preview = {};
    }
    editor
      .chain()
      .focus()
      .setBookmark({
        href,
        title: preview.title ?? null,
        description: preview.description ?? null,
        image: preview.image ?? null,
        site: preview.site ?? null,
      })
      .run();
    setUploadMessage(preview.title ? '✅ 북마크가 추가되었습니다!' : '⚠️ 링크 정보를 못 가져와 주소로만 추가했어요.');
    setTimeout(() => setUploadMessage(''), 2500);
    setIsBookmarkLoading(false);
  };

  const displayMessage = uploadMessage || message;

  if (!editor) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 p-8 mb-4 text-center text-sm text-gray-400">
        에디터 로딩 중...
      </div>
    );
  }

  return (
    <>
      <div className="relative bg-white dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-hidden mb-4">
        {/* 제목 */}
        <div className="px-5 pt-5 pb-4">
          <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
            제목
          </label>
          <input
            type="text"
            value={title || ''}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="글 제목을 입력하세요"
            className="w-full text-2xl sm:text-[1.65rem] font-bold leading-snug tracking-tight bg-transparent text-gray-900 dark:text-white placeholder-gray-300 dark:placeholder-gray-600 border-0 outline-none"
          />
        </div>

        <div className="h-px bg-gray-100 dark:bg-gray-800 mx-5" />

        {/* 작성일자 · 카테고리 · 중요공지 — 한 줄 */}
        <div className="px-5 py-4 flex items-end gap-2">
          <div className="w-[7.75rem] flex-shrink-0">
            <label
              htmlFor="memo-editor-date"
              className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2"
            >
              작성일자
            </label>
            <input
              id="memo-editor-date"
              type="date"
              value={createdDate ?? ''}
              max={(() => {
                const d = new Date();
                return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
              })()}
              onChange={(e) => {
                if (e.target.value) onCreatedDateChange?.(e.target.value);
              }}
              style={{ touchAction: 'manipulation' }}
              className="w-full h-11 px-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 text-sm text-gray-900 dark:text-white outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
            />
          </div>
          <div className="flex-1 min-w-0">
            <label
              htmlFor="memo-editor-category"
              className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2"
            >
              카테고리
            </label>
            <select
              id="memo-editor-category"
              value={selectedCategoryId ?? ''}
              onChange={(e) => onCategoryChange(e.target.value ? e.target.value : null)}
              style={{ touchAction: 'manipulation' }}
              className="w-full h-11 px-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 text-sm text-gray-900 dark:text-white outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors truncate"
            >
              <option value="">없음 (미분류)</option>
              {(() => {
                // 최상위 → 자식 순으로 정렬, 자식은 '— ' 들여쓰기 (부모·자식 모두 선택 가능)
                const roots = categories.filter((c) => !c.parent_id);
                const ordered: MemoEditorCategory[] = [];
                for (const root of roots) {
                  ordered.push(root);
                  for (const child of categories.filter((c) => c.parent_id === root.id)) {
                    ordered.push(child);
                  }
                }
                for (const c of categories) {
                  if (!ordered.some((o) => o.id === c.id)) ordered.push(c);
                }
                return ordered.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.parent_id ? `— ${cat.name}` : cat.name}
                  </option>
                ));
              })()}
            </select>
          </div>
          {onPinnedChange && (
            <div className="flex-shrink-0">
              <span
                id="memo-editor-pinned-label"
                className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2 whitespace-nowrap"
              >
                공지
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={isPinned}
                aria-labelledby="memo-editor-pinned-label"
                title={isPinned ? '공지 해제' : '공지로 표시 — Diary 를 열면 가장 먼저 보이는 탭에 고정돼요'}
                onClick={() => onPinnedChange(!isPinned)}
                style={{ touchAction: 'manipulation' }}
                className={`w-full min-w-11 h-11 flex items-center justify-center rounded-xl border transition-colors ${
                  isPinned
                    ? 'border-amber-400 dark:border-amber-600 bg-amber-100 dark:bg-amber-900/30'
                    : 'border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80'
                }`}
              >
                <span aria-hidden className={`text-base transition ${isPinned ? '' : 'grayscale opacity-40'}`}>📌</span>
              </button>
            </div>
          )}
        </div>

        <div className="h-px bg-gray-100 dark:bg-gray-800 mx-5" />

        {/* 본문 — 하단 고정 바(툴바+버튼)용 여백은 .ProseMirror padding 으로 확보 */}
        <div className="px-0">
          <p className="px-5 pt-3 text-xs font-medium text-gray-500 dark:text-gray-400">본문</p>
          <EditorContent editor={editor} />
        </div>
        {/* N년 전 오늘 쓴 글 — 작성일자 기준, 본문 바로 아래에 북마크 카드 모양으로 */}
        <OnThisDay date={createdDate} excludeId={contentKey && contentKey !== 'new' ? contentKey : null} />
      </div>
      {/* 모바일은 툴바가 두 줄이라 하단 바가 한 줄만큼 더 높음 */}
      <div className="h-11 md:hidden" aria-hidden />
      {/* 키보드가 떠 있으면 도구 막대가 그만큼 올라오므로, 글 끝까지 밀어 올릴 수 있게 여백 추가 */}
      {keyboardInset > 0 && <div style={{ height: keyboardInset }} aria-hidden />}
      {/* 팔레트가 열리면 하단 바가 높아지므로 본문 끝이 가려지지 않게 여백 추가 */}
      {paletteOpen && <div className="h-20" aria-hidden />}

      {/*
        하단 고정 바 — 서식 툴바 + 취소/저장.
        스크롤 위치와 무관하게 항상 보이므로 긴 글 아래쪽을 편집할 때도 바로 서식 적용 가능.
        오버레이(z-[110]) 안에서 렌더되므로 FooterNav(z-[100]) 위에 놓임.
      */}
      <div
        ref={bottomBarRef}
        style={keyboardInset > 0 ? { bottom: keyboardInset } : undefined}
        // 접었을 때도 지우지 않고 숨기기만 함 — 사진 고르기 input 이 이 안에 있음
        className={`${showBottomBar ? '' : 'hidden '}fixed bottom-0 left-0 right-0 z-[120] bg-white/95 dark:bg-gray-900/95 backdrop-blur-sm border-t border-gray-200 dark:border-gray-800 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] ${
          keyboardInset > 0 ? '' : 'pb-[env(safe-area-inset-bottom,0px)]'
        }`}
      >
        <div className="max-w-2xl mx-auto">
          {/* 글자색·형광펜 팔레트 (툴바 A 버튼으로 열고 닫음) */}
          {paletteOpen && (
            <div className="px-3 pt-2 pb-1.5 space-y-1.5 border-b border-gray-100 dark:border-gray-800" style={{ touchAction: 'manipulation' }}>
              {[
                { name: '글자색', list: TEXT_COLORS, current: tb?.color ?? null, kind: 'color' as const },
                { name: '형광펜', list: HIGHLIGHT_COLORS, current: tb?.highlight ?? null, kind: 'highlight' as const },
              ].map((row) => (
                <div key={row.name} className="flex items-center gap-2" role="group" aria-label={row.name}>
                  <span className="w-10 flex-shrink-0 text-[11px] font-medium text-gray-500 dark:text-gray-400">{row.name}</span>
                  <div className="flex items-center gap-1 overflow-x-auto scrollbar-hide">
                    {row.list.map((c) => {
                      const selected = row.current === c.value;
                      return (
                        <button
                          key={c.label}
                          type="button"
                          title={`${row.name} ${c.label}`}
                          aria-label={`${row.name} ${c.label}`}
                          aria-pressed={selected}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            const chain = editor.chain().focus();
                            if (row.kind === 'color') {
                              if (c.value) chain.setColor(c.value).run();
                              else chain.unsetColor().run();
                            } else if (c.value) {
                              chain.setHighlight({ color: c.value }).run();
                            } else {
                              chain.unsetHighlight().run();
                            }
                          }}
                          className={`flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center border transition-shadow ${
                            selected
                              ? 'border-blue-500 ring-2 ring-blue-200 dark:ring-blue-900'
                              : 'border-gray-200 dark:border-gray-700 hover:ring-2 hover:ring-gray-200 dark:hover:ring-gray-700'
                          }`}
                          style={row.kind === 'highlight' && c.value ? { backgroundColor: c.value } : undefined}
                        >
                          {row.kind === 'color' ? (
                            <span className="text-[13px] font-bold" style={{ color: c.value ?? undefined }}>
                              A
                            </span>
                          ) : c.value ? null : (
                            <span className="text-[11px] text-gray-400">✕</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          {/* 사진 묶음을 골랐을 때 — 배치 바꾸기 */}
          {tb?.photoGroup && (() => {
            const attrs = JSON.parse(tb.photoGroup) as { layout: string; images: PhotoGroupImage[] };
            const images = (attrs.images ?? []).map((i) => i.src);
            const current = normalizeLayout(attrs.layout, images.length);
            return (
              <div className="flex items-center gap-2 border-b border-gray-100 px-3 py-1.5 dark:border-gray-800">
                <span className="min-w-0 flex-1 truncate text-xs text-gray-600 dark:text-gray-300">
                  사진 {images.length}장 · {PHOTO_LAYOUT_LABEL[current]}
                </span>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setRelayout({ images, current })}
                  className="h-8 flex-shrink-0 rounded-lg bg-gray-900 px-3 text-xs font-semibold text-white dark:bg-gray-100 dark:text-gray-900"
                >
                  배치 바꾸기
                </button>
              </div>
            );
          })()}
          {/* 서식 툴바 — 좌우 스크롤 없이 한 화면에 모두. 모바일: 8칸 × 2줄, 넓은 화면: 16칸 한 줄 */}
          <div
            className="grid grid-cols-8 gap-0.5 px-2 pt-1.5 pb-1 md:grid-cols-[repeat(16,minmax(0,1fr))]"
            // 버튼을 눌러도 본문 포커스가 빠지지 않게 — 키보드가 내려갔다 올라오며 화면이 출렁이는 것 방지
            onMouseDown={(e) => e.preventDefault()}
            style={{ touchAction: 'manipulation' }}
          >
            <ToolbarGroup label="실행 취소">
              <button
                type="button"
                title="되돌리기 (Ctrl+Z)"
                aria-label="되돌리기"
                onClick={() => editor.chain().focus().undo().run()}
                disabled={!tb?.canUndo}
                className={`${toolBtnClass(false)} disabled:opacity-30 disabled:pointer-events-none`}
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M9 14L4 9l5-5" />
                  <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
                </svg>
              </button>
              <button
                type="button"
                title="다시 실행 (Ctrl+Shift+Z)"
                aria-label="다시 실행"
                onClick={() => editor.chain().focus().redo().run()}
                disabled={!tb?.canRedo}
                className={`${toolBtnClass(false)} disabled:opacity-30 disabled:pointer-events-none`}
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M15 14l5-5-5-5" />
                  <path d="M20 9H9a5 5 0 0 0 0 10h3" />
                </svg>
              </button>
            </ToolbarGroup>

            <ToolbarDivider />

            <ToolbarGroup label="텍스트 스타일">
              <button
                type="button"
                title="굵게"
                onClick={() => editor.chain().focus().toggleBold().run()}
                className={toolBtnClass(!!tb?.bold)}
              >
                <strong>B</strong>
              </button>
              <button
                type="button"
                title="기울임"
                onClick={() => editor.chain().focus().toggleItalic().run()}
                className={toolBtnClass(!!tb?.italic)}
              >
                <em>I</em>
              </button>
              <button
                type="button"
                title="밑줄"
                onClick={() => editor.chain().focus().toggleUnderline().run()}
                className={toolBtnClass(!!tb?.underline)}
              >
                <u>U</u>
              </button>
              <button
                type="button"
                title="글자색·형광펜"
                aria-label="글자색·형광펜"
                aria-expanded={paletteOpen}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPaletteOpen((v) => !v)}
                className={toolBtnClass(paletteOpen)}
              >
                <span className="flex flex-col items-center leading-none">
                  <span
                    className="text-sm font-bold px-0.5 rounded-sm"
                    style={{ color: tb?.color ?? undefined, backgroundColor: tb?.highlight ?? undefined }}
                  >
                    A
                  </span>
                  <span
                    aria-hidden
                    className="mt-0.5 block w-4 h-[3px] rounded-full"
                    style={{ backgroundColor: tb?.color ?? tb?.highlight ?? 'currentColor', opacity: tb?.color || tb?.highlight ? 1 : 0.35 }}
                  />
                </span>
              </button>
            </ToolbarGroup>

            <ToolbarDivider />

            <ToolbarGroup label="제목">
              <button
                type="button"
                title="제목 1"
                onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                className={toolBtnClass(!!tb?.h1)}
              >
                <span className="text-xs font-bold">H1</span>
              </button>
              <button
                type="button"
                title="제목 2"
                onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                className={toolBtnClass(!!tb?.h2)}
              >
                <span className="text-xs font-bold">H2</span>
              </button>
              <button
                type="button"
                title="제목 3"
                onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                className={toolBtnClass(!!tb?.h3)}
              >
                <span className="text-xs font-bold">H3</span>
              </button>
            </ToolbarGroup>

            <ToolbarDivider />

            <ToolbarGroup label="목록·인용">
              <button
                type="button"
                title="목록"
                onClick={() => editor.chain().focus().toggleBulletList().run()}
                className={toolBtnClass(!!tb?.bulletList)}
              >
                <span className="text-xs">•</span>
              </button>
              <button
                type="button"
                title="할 일"
                onClick={() => editor.chain().focus().toggleTaskList().run()}
                className={toolBtnClass(!!tb?.taskList)}
              >
                <span className="text-xs">☑</span>
              </button>
              <button
                type="button"
                title="인용"
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
                className={toolBtnClass(!!tb?.blockquote)}
              >
                <span className="text-xs">&quot;</span>
              </button>
              <button
                type="button"
                title="코드"
                onClick={() => editor.chain().focus().toggleCodeBlock().run()}
                className={toolBtnClass(!!tb?.codeBlock)}
              >
                <span className="text-[10px] font-mono">{'<>'}</span>
              </button>
            </ToolbarGroup>

            <ToolbarDivider />

            <ToolbarGroup label="링크·이미지">
              <button
                type="button"
                title="링크"
                onClick={() => {
                  const url = prompt('링크 URL을 입력하세요:', 'https://');
                  if (url) editor.chain().focus().setLink({ href: url }).run();
                }}
                className={toolBtnClass(!!tb?.link)}
              >
                <span className="text-xs">🔗</span>
              </button>
              <button
                type="button"
                title="링크 북마크 카드"
                aria-label="링크 북마크 카드"
                onClick={handleInsertBookmark}
                disabled={isBookmarkLoading}
                className={`${toolBtnClass(false)} disabled:opacity-50`}
              >
                <span className="text-xs">{isBookmarkLoading ? '⏳' : '🔖'}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleImageUpload}
                className="hidden"
              />
              <button
                type="button"
                title={`이미지 (한 번에 최대 ${MAX_IMAGES_PER_UPLOAD}장)`}
                aria-label={`이미지 추가 (한 번에 최대 ${MAX_IMAGES_PER_UPLOAD}장)`}
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading}
                className={`${toolBtnClass(false)} disabled:opacity-50`}
              >
                <span className="text-xs">{isUploading ? '⏳' : '📷'}</span>
              </button>
            </ToolbarGroup>
          </div>

          {/* 메시지 + 취소/저장 */}
          <div className="flex items-center gap-2 px-3 pb-2.5 pt-1 border-t border-gray-100 dark:border-gray-800">
            <p
              className={`flex-1 min-w-0 truncate text-xs ${
                displayMessage
                  ? displayMessage.includes('✅')
                    ? 'text-green-600'
                    : 'text-red-600'
                  : 'text-gray-400'
              }`}
              aria-live="polite"
            >
              {displayMessage}
            </p>
            {keyboardUp && (
              <button
                type="button"
                // 누를 때 본문 포커스를 뺏지 않게(키보드가 내려가지 않게)
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setKbToolsOpen(false)}
                aria-label="서식 도구 접기"
                title="서식 도구 접기"
                className="flex-shrink-0 h-10 w-10 rounded-xl flex items-center justify-center text-gray-500 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={onCancel}
              style={{ touchAction: 'manipulation' }}
              className="flex-shrink-0 h-10 px-4 rounded-xl text-sm font-medium bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              취소
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={isSaving}
              style={{ touchAction: 'manipulation' }}
              className="flex-shrink-0 h-10 px-5 rounded-xl text-sm font-semibold bg-gray-900 dark:bg-gray-100 hover:bg-gray-800 dark:hover:bg-white text-white dark:text-gray-900 disabled:opacity-50 transition-colors"
            >
              {isSaving ? '저장 중...' : isEditing ? '수정 완료' : '저장'}
            </button>
          </div>
        </div>
      </div>

      {/* 키보드가 떠 있고 도구 상자를 접어 둔 동안 — 키보드 바로 위 오른쪽에 펼치기 버튼 */}
      {keyboardUp && !kbToolsOpen && (
        <div className="fixed right-3 z-[121] flex items-center gap-2" style={{ bottom: keyboardInset + 10 }}>
          {displayMessage && (
            <span className="max-w-[60vw] truncate rounded-full bg-gray-900/85 px-3 py-1.5 text-xs text-white" aria-live="polite">
              {displayMessage}
            </span>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setKbToolsOpen(true)}
            aria-label="서식 도구 열기"
            title="서식 도구 열기"
            style={{ touchAction: 'manipulation' }}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-gray-900 text-white shadow-lg ring-1 ring-black/10 dark:bg-gray-100 dark:text-gray-900"
          >
            <span className="text-[15px] font-bold leading-none" aria-hidden="true">Aa</span>
          </button>
        </div>
      )}

      {pendingPhotos && (
        <PhotoLayoutSheet
          images={pendingPhotos.previews}
          onCancel={closePendingPhotos}
          onPick={(layout) => {
            const { files, skipped } = pendingPhotos;
            closePendingPhotos();
            void uploadAndInsert(files, layout, skipped);
          }}
        />
      )}
      {relayout && (
        <PhotoLayoutSheet
          images={relayout.images}
          current={relayout.current}
          onCancel={() => setRelayout(null)}
          onPick={(layout) => {
            editor?.chain().focus().setPhotoGroupLayout(layout).run();
            setRelayout(null);
          }}
        />
      )}

      <style jsx global>{`
        .ProseMirror {
          outline: none;
          min-height: 280px;
          padding: 0.5rem 1.25rem 2rem;
          font-size: 0.9375rem;
          line-height: 1.8;
        }
        .ProseMirror p.is-editor-empty:first-child::before {
          color: #d1d5db;
          content: attr(data-placeholder);
          float: left;
          height: 0;
          pointer-events: none;
        }
        .dark .ProseMirror p.is-editor-empty:first-child::before {
          color: #4b5563;
        }
        .scrollbar-hide {
          -ms-overflow-style: none;
          scrollbar-width: none;
        }
        .scrollbar-hide::-webkit-scrollbar {
          display: none;
        }
        .ProseMirror h1 {
          font-size: 2em;
          font-weight: bold;
          margin-top: 0.5em;
          margin-bottom: 0.5em;
        }
        .ProseMirror h2 {
          font-size: 1.5em;
          font-weight: bold;
          margin-top: 0.5em;
          margin-bottom: 0.5em;
        }
        .ProseMirror h3 {
          font-size: 1.25em;
          font-weight: bold;
          margin-top: 0.5em;
          margin-bottom: 0.5em;
        }
        /* 할 일(체크박스) 목록 스타일은 globals.css (상세 화면과 공통) */
      `}</style>
    </>
  );
}
