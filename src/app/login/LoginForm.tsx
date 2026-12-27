'use client';

import { useActionState } from 'react';
import { signInWithPasswordAction, signUpWithPasswordAction, type AuthActionState } from '../actions/auth';
import { PASSWORD_HINT, PASSWORD_MIN_LENGTH } from '../../lib/passwordPolicy';

const initialState: AuthActionState = {};

export function LoginForm() {
  const [signInState, signInAction, signInPending] = useActionState(signInWithPasswordAction, initialState);
  const [signUpState, signUpAction, signUpPending] = useActionState(signUpWithPasswordAction, initialState);

  return (
    <div className="w-full max-w-sm space-y-4">
      <form action={signInAction} className="space-y-3">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">로그인</h1>
        <input
          name="email"
          type="email"
          required
          placeholder="email@example.com"
          className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
        />
        <input
          name="password"
          type="password"
          required
          placeholder="비밀번호"
          className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
        />
        {signInState?.error && <p className="text-sm text-red-600">{signInState.error}</p>}
        <button
          type="submit"
          disabled={signInPending}
          className="w-full py-2 rounded-lg bg-gray-900 dark:bg-gray-100 hover:bg-gray-800 dark:hover:bg-white text-white dark:text-gray-900 font-medium disabled:opacity-50"
        >
          {signInPending ? '로그인 중...' : '로그인'}
        </button>
      </form>

      <div className="h-px bg-gray-200 dark:bg-gray-700" />

      <form action={signUpAction} className="space-y-3">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white">회원가입</h2>
        <input
          name="email"
          type="email"
          required
          placeholder="email@example.com"
          className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
        />
        <input
          name="password"
          type="password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          autoComplete="new-password"
          placeholder={`비밀번호(${PASSWORD_MIN_LENGTH}자 이상)`}
          className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
        />
        <p className="text-xs text-gray-500 dark:text-gray-400">{PASSWORD_HINT}</p>
        {signUpState?.error && <p className="text-sm text-red-600">{signUpState.error}</p>}
        <button
          type="submit"
          disabled={signUpPending}
          className="w-full py-2 rounded-lg bg-gray-900 hover:bg-black text-white font-medium disabled:opacity-50"
        >
          {signUpPending ? '가입 중...' : '회원가입'}
        </button>
      </form>
    </div>
  );
}


