'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from './AuthProvider';

interface AuthGuardProps {
  children: React.ReactNode;
}

function AuthChecking() {
  return (
    <div className="min-h-screen bg-[rgb(254,252,247)] dark:bg-gray-900 flex items-center justify-center">
      <div className="text-center">
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mb-4"></div>
        <p className="text-sm text-gray-600 dark:text-gray-400">인증 확인 중...</p>
      </div>
    </div>
  );
}

/**
 * AuthGuard: AuthProvider 의 공유 user 를 사용 (추가 getUser 네트워크 호출 없음)
 *
 * 로그인은 서버 액션이 쿠키를 심고 /ledger 로 보내는 방식이라, 로그인 화면에서 이미 "로그인 안 됨"으로
 * 확인해 둔 AuthProvider 의 값이 그대로 남는다. 그 값만 믿고 /login 으로 보내면 로그인 화면(서버)은
 * 쿠키를 보고 다시 /ledger 로 보내 두 화면을 끝없이 오간다.
 * → 로그인 안 됨으로 보일 때는 쿠키 기준으로 한 번 더 확인한 뒤에만 /login 으로 보낸다.
 */
export function AuthGuard({ children }: AuthGuardProps) {
  const router = useRouter();
  const { user, isLoading, isAuthenticated, refreshUser } = useAuth();
  const [recheckedLoggedOut, setRecheckedLoggedOut] = useState(false);

  useEffect(() => {
    if (isLoading || isAuthenticated) return;

    let cancelled = false;
    refreshUser()
      .catch(() => null)
      .then((next) => {
        if (cancelled || next) return;
        setRecheckedLoggedOut(true);
        router.replace('/login');
      });

    return () => {
      cancelled = true;
    };
  }, [isLoading, isAuthenticated, refreshUser, router]);

  if (isLoading) return <AuthChecking />;

  if (!user) {
    // 다시 확인하는 동안에는 빈 화면 대신 확인 중 표시
    return recheckedLoggedOut ? null : <AuthChecking />;
  }

  return <>{children}</>;
}
