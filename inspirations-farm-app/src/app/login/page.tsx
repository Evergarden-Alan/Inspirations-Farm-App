import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { isValidSessionToken } from "@/lib/auth";
import { SESSION_COOKIE_NAME, encodeRedirectPath, sanitizeReturnTo } from "@/lib/auth-core";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface LoginPageProps {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const requested = typeof params.returnTo === "string" ? params.returnTo : "/";
  const returnTo = sanitizeReturnTo(requested);
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (isValidSessionToken(token)) redirect(encodeRedirectPath(returnTo));
  return (
    <main className="farm-lock flex min-h-screen items-center justify-center p-4">
      <section className="w-full max-w-sm rounded-[2rem_2rem_0.75rem_2rem] border border-[var(--farm-line)] bg-[var(--farm-paper)]/95 p-8 text-center shadow-[0_30px_80px_rgb(38_56_46_/_18%)] sm:p-10">
        <p className="farm-kicker">PRIVATE GARDEN</p>
        <h1 className="farm-display mt-2 text-3xl font-semibold text-[var(--farm-ink)]">欢迎回到农场</h1>
        <p className="mt-2 text-sm text-[var(--farm-muted)]">输入密钥，继续照看你的灵感。</p>
        <LoginForm returnTo={returnTo} />
      </section>
    </main>
  );
}
