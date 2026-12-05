import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { ThemeToggle } from "@/components/app-shell/theme-toggle";
import { SessionUserMenu } from "@/components/app-shell/session-widgets";
import { Logo } from "@/components/journal/logo";
import { Skeleton } from "@/components/ui/skeleton";
import { SessionHydration } from "@/components/session-hydration";
import { getSession } from "@/lib/auth/session";

/** 封面頁的外框：只有桌面與頂欄，沒有分頁；翻開後才進到內頁外框 */
export default function BookLayout({ children }: { children: ReactNode }) {
  return (
    <div className="paper-dots flex min-h-full flex-1 flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-4 md:px-6">
        <Logo />
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <SessionUserMenu />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 pb-10 md:px-6">
        <Suspense fallback={<Skeleton className="mx-auto mt-10 h-[544px] w-[420px] max-w-full rounded-[18px]" />}>
          <BookGate>{children}</BookGate>
        </Suspense>
      </main>
    </div>
  );
}

async function BookGate({ children }: { children: ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!session.profile?.onboarded_at) redirect("/onboarding");
  return <SessionHydration>{children}</SessionHydration>;
}
