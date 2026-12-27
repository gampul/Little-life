import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createSupabaseServer } from '../../../lib/supabase_ssr';
import { APP_HORIZONTAL_CONTAINER } from '../../components/container';
import { MemoDetailTopBar, MemoDetailFooter, MemoDetailActions } from './MemoDetailClient';
import { MemoPhotoLightbox } from './MemoPhotoLightbox';

interface MemoDetail {
  id: string;
  title: string;
  content: string;
  created_at?: string;
  updated_at?: string;
}

// 서버 렌더 — 하이드레이션 불일치 방지를 위해 KST 고정 포맷
const DATE_TIME_FMT = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

function formatDateTime(dateStr?: string): string {
  if (!dateStr) return '';
  return DATE_TIME_FMT.format(new Date(dateStr));
}

/** 기존 HTML 본문 <img>에 lazy/async 주입 (속성 없으면만) */
function injectLazyImgAttrs(html: string): string {
  return html.replace(/<img\b([^>]*?)>/gi, (_match, attrs: string) => {
    let next = attrs;
    if (!/\bloading\s*=/i.test(next)) next += ' loading="lazy"';
    if (!/\bdecoding\s*=/i.test(next)) next += ' decoding="async"';
    return `<img${next}>`;
  });
}

/** 링크 공유 미리보기용 — 글 제목·요약·커버를 OG 로 노출 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createSupabaseServer();
  const { data } = await supabase
    .from('memos')
    .select('title, excerpt, cover_image')
    .eq('id', id)
    .maybeSingle<{ title: string | null; excerpt: string | null; cover_image: string | null }>();

  if (!data) {
    return { title: '다이어리' };
  }

  const title = data.title || '제목 없음';
  const description = (data.excerpt || '').slice(0, 120) || undefined;
  const images = data.cover_image ? [data.cover_image] : undefined;

  return {
    title,
    description,
    openGraph: { title, description, type: 'article', images },
    twitter: { card: images ? 'summary_large_image' : 'summary', title, description, images },
  };
}

export default async function MemoDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createSupabaseServer();

  // 상세는 본문(content)까지 필요. 실존 컬럼만 select (likes/comments 컬럼 없음 — 400 방지)
  const { data: memo, error } = await supabase
    .from('memos')
    .select('id, title, content, created_at, updated_at')
    .eq('id', id)
    .single<MemoDetail>();

  if (error || !memo) {
    return (
      <div className="min-h-screen bg-[rgb(254,252,247)] dark:bg-gray-900">
        <div className={`${APP_HORIZONTAL_CONTAINER} py-8`}>
          <div className="text-center py-20">
            <div className="text-4xl mb-4">📭</div>
            <p className="text-gray-500 dark:text-gray-400">글을 찾을 수 없습니다</p>
            <Link
              href="/memo"
              className="inline-block mt-4 px-4 py-2 text-sm bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-lg hover:bg-gray-800 dark:hover:bg-white"
            >
              목록으로 돌아가기
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isHtml = /<[a-z][\s\S]*>/i.test(memo.content);
  const htmlContent = isHtml ? injectLazyImgAttrs(memo.content) : memo.content;

  return (
    <div className="min-h-screen bg-[rgb(254,252,247)] dark:bg-gray-900 pb-40">

      {/* 상단 네비게이션 — 인터랙션은 client 섬 */}
      <div className="sticky top-0 z-10 bg-white/80 dark:bg-gray-900/80 backdrop-blur-sm border-b border-gray-200 dark:border-gray-800">
        <div className={`${APP_HORIZONTAL_CONTAINER} py-3 flex items-center justify-between`}>
          <MemoDetailTopBar />
        </div>
      </div>

      {/* 본문 */}
      <div className={`${APP_HORIZONTAL_CONTAINER} py-6`}>
        <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white mb-3 leading-tight">
          {memo.title || '제목 없음'}
        </h1>

        <div className="flex items-center gap-3 text-sm text-gray-500 dark:text-gray-400 mb-6 pb-4 border-b border-gray-200 dark:border-gray-700">
          <span>{formatDateTime(memo.created_at)}</span>
          {memo.updated_at && memo.updated_at !== memo.created_at && (
            <span className="text-xs text-gray-400">(수정됨)</span>
          )}
        </div>

        {/* 본문 사진을 누르면 전체 화면으로 (콜라주에서 잘린 부분까지, 좌우로 넘겨 보기) */}
        <MemoPhotoLightbox date={new Date(new Date(memo.created_at || Date.now()).getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10)} />
        <div
          className="memo-content prose prose-sm dark:prose-invert max-w-none mb-8 text-[14px]"
          style={{ lineHeight: 1.8 }}
        >
          {isHtml ? (
            <div dangerouslySetInnerHTML={{ __html: htmlContent }} />
          ) : (
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                img: ({ node: _node, ...props }) => (
                  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
                  <img {...props} loading="lazy" decoding="async" />
                ),
              }}
            >
              {memo.content}
            </ReactMarkdown>
          )}
        </div>

        <MemoDetailFooter id={memo.id} title={memo.title} />
      </div>

      {/* 수정/삭제 고정 버튼 — sticky 바 바깥(뷰포트 기준 fixed) */}
      <MemoDetailActions id={memo.id} />

    </div>
  );
}
