import Link from 'next/link';

export const metadata = { title: '이용약관' };

const UPDATED = '2026년 12월 9일';

export default function TermsPage() {
  return (
    <main className="mx-auto max-w-2xl px-5 py-10 text-[15px] leading-relaxed text-gray-800 dark:text-gray-200">
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Little Life 이용약관</h1>
      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">시행일: {UPDATED}</p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">1. 서비스</h2>
      <p className="mt-2">
        Little Life는 루틴·건강 기록, 일기, 가계부, 자산을 관리하는 개인용 웹 앱입니다. 계정이 있는 사용자만 쓸 수 있습니다.
      </p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">2. 계정</h2>
      <p className="mt-2">계정과 비밀번호는 본인이 관리하며, 계정으로 이루어진 활동은 본인의 책임입니다.</p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">3. 기록의 권리</h2>
      <p className="mt-2">앱에 입력한 기록은 입력한 사용자의 것입니다. 앱은 기록을 저장하고 보여 주는 데에만 씁니다.</p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">4. 외부 서비스 연결</h2>
      <p className="mt-2">
        구글 캘린더를 연결하면 앱에서 추가·수정·삭제한 일정이 구글 캘린더에 그대로 반영됩니다. 연결은 언제든 끊을 수 있습니다.
        구글 캘린더 자체의 이용에는 구글의 약관이 적용됩니다.
      </p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">5. 책임의 한계</h2>
      <p className="mt-2">
        앱은 있는 그대로 제공되며, 중단이나 오류 없이 동작한다고 보장하지 않습니다. AI가 만든 요약·조언과 가계부·자산 수치는
        참고용이며, 재무·건강에 관한 전문적인 조언이 아닙니다.
      </p>

      <h2 className="mt-8 text-lg font-semibold text-gray-900 dark:text-white">6. 변경</h2>
      <p className="mt-2">약관이 바뀌면 이 화면에 새 시행일과 함께 올립니다.</p>

      <p className="mt-10 text-sm text-gray-500 dark:text-gray-400">
        <Link href="/privacy" className="underline">
          개인정보처리방침
        </Link>
        {' · '}
        <Link href="/login" className="underline">
          Little Life로 가기
        </Link>
      </p>
    </main>
  );
}
