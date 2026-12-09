import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createSupabaseServer } from '../../lib/supabase_ssr';
import { LoginForm } from './LoginForm';
import { GlobalNav } from '../components/GlobalNav';

export default async function LoginPage() {
  const supabase = await createSupabaseServer();
  const { data } = await supabase.auth.getUser();
  if (data.user) redirect('/ledger');

  return (
    <div className="min-h-screen bg-[rgb(254,252,247)] dark:bg-gray-900">
      <GlobalNav />
      <div className="flex items-center justify-center p-6">
        <LoginForm />
      </div>
      <p className="pb-8 text-center text-xs text-gray-400 dark:text-gray-500">
        <Link href="/privacy" className="hover:underline">
          개인정보처리방침
        </Link>
        {' · '}
        <Link href="/terms" className="hover:underline">
          이용약관
        </Link>
      </p>
    </div>
  );
}


