import Link from 'next/link';

export const metadata = { title: '개인정보처리방침' };

const UPDATED = '2026년 12월 9일';

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl px-5 py-10 text-[15px] leading-relaxed text-gray-800 dark:text-gray-200">
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Little Life 개인정보처리방침</h1>
      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">시행일: {UPDATED}</p>

      <p className="mt-6">
        Little Life는 매일의 루틴·건강 기록, 일기, 가계부, 자산을 한곳에서 관리하는 개인용 웹 앱입니다. 이 문서는 앱이 어떤
        정보를 다루고 어떻게 쓰는지 설명합니다.
      </p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">1. 다루는 정보</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>계정 정보: 로그인에 쓰는 이메일 주소</li>
        <li>사용자가 직접 입력한 기록: 루틴 체크, 체중·식사 메모와 사진, 일기, 가계부 거래, 자산 정보</li>
        <li>구글 캘린더를 연결한 경우: 구글 캘린더 일정(제목, 날짜·시간, 장소, 메모)과 캘린더 목록</li>
      </ul>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">2. 쓰는 목적</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>입력한 기록을 저장하고 화면에 보여 주기 위해</li>
        <li>사용자가 요청했을 때 기록을 바탕으로 AI 요약·조언을 만들기 위해</li>
        <li>구글 캘린더 일정을 앱의 달력에 보여 주고, 사용자가 앱에서 추가·수정·삭제한 일정을 구글 캘린더에 반영하기 위해</li>
      </ul>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">3. 구글 사용자 데이터</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>
          요청하는 권한: 캘린더 일정 보기·수정(<code>calendar.events</code>), 캘린더 목록 보기(
          <code>calendar.calendarlist.readonly</code>)
        </li>
        <li>구글 캘린더 일정은 화면에 보여 줄 때 구글에서 바로 불러오며, 앱의 데이터베이스에 저장하지 않습니다.</li>
        <li>연결을 유지하기 위한 인증 토큰만 저장하며, 본인 계정으로만 접근할 수 있습니다.</li>
        <li>일정은 사용자가 앱에서 직접 추가·수정·삭제할 때만 바뀝니다.</li>
        <li>구글 사용자 데이터를 광고에 쓰거나, 제3자에게 팔거나 넘기지 않으며, AI 기능에 보내지 않습니다.</li>
        <li>
          앱의 달력에서 &ldquo;연결 끊기&rdquo;를 누르면 구글 권한이 회수되고 저장한 토큰이 삭제됩니다. 구글 계정의 &ldquo;서드 파티 앱 및
          서비스&rdquo; 설정에서도 언제든 권한을 거둘 수 있습니다.
        </li>
      </ul>
      <p className="mt-2">
        Little Life가 Google API에서 받은 정보를 쓰고 다른 앱으로 옮기는 방식은 제한적 사용 요건을 포함한{' '}
        <a
          href="https://developers.google.com/terms/api-services-user-data-policy"
          className="text-blue-600 underline dark:text-blue-400"
          target="_blank"
          rel="noopener noreferrer"
        >
          Google API 서비스 사용자 데이터 정책
        </a>
        을 따릅니다.
      </p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">4. 보관과 처리 위탁</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>기록과 사진은 Supabase(데이터베이스·파일 저장소)에 보관하며, 본인 계정으로만 읽고 쓸 수 있게 제한합니다.</li>
        <li>앱은 Vercel에서 실행됩니다.</li>
        <li>AI 기능을 쓸 때는 요약에 필요한 기록이 OpenAI에 전달됩니다.</li>
      </ul>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">5. 보관 기간과 삭제</h2>
      <p className="mt-2">
        기록은 사용자가 지우거나 계정을 없앨 때까지 보관합니다. 앱 안에서 각 기록을 직접 지울 수 있으며, 계정과 모든 기록의 삭제를
        운영자에게 요청할 수 있습니다.
      </p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">6. 문의</h2>
      <p className="mt-2">
        이 방침이나 정보 삭제에 관한 문의는{' '}
        <a
          href="https://github.com/gampul/Little-life/issues"
          className="text-blue-600 underline dark:text-blue-400"
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub 저장소의 Issues
        </a>
        로 남겨 주세요.
      </p>

      <p className="mt-10 text-sm text-gray-500 dark:text-gray-400">
        <Link href="/terms" className="underline">
          이용약관
        </Link>
        {' · '}
        <Link href="/login" className="underline">
          Little Life로 가기
        </Link>
      </p>
    </main>
  );
}
