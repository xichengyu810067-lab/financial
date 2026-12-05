"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { cn } from "cn";
import { Logo } from "@/components/journal/logo";
import { isActivePath, NAV_ITEMS } from "./nav";
import { ThemeToggle } from "./theme-toggle";

/**
 * 頂欄：標誌字（回封面）、頂部分頁、帳本名稱、深淺色、使用者。
 * 目前分頁要讀網址（usePathname），在動態路由（/days/[date]）預先算靜態外殼時拿不到，
 * 所以把會讀網址的部分包在 Suspense 裡，外殼先畫沒有標示目前頁的分頁列。
 * 帳本名稱與使用者選單由外框（Server Component）傳進來，它們會等伺服器預載的登入資料。
 */
export function TopNav({ ledgerName, userMenu }: { ledgerName: ReactNode; userMenu: ReactNode }) {
  return (
    <header className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 md:px-6">
      <Link href="/cover" aria-label="回到封面" className="shrink-0">
        <Logo />
      </Link>
      <Suspense fallback={<NavTabs pathname={null} />}>
        <ActiveNavTabs />
      </Suspense>
      <div className="ml-auto flex items-center gap-2">
        <span className="hidden max-w-40 truncate font-hand text-[15px] text-muted-foreground sm:block">
          {ledgerName}
        </span>
        <ThemeToggle />
        {userMenu}
      </div>
    </header>
  );
}

function ActiveNavTabs() {
  const pathname = usePathname();
  return <NavTabs pathname={pathname} />;
}

function NavTabs({ pathname }: { pathname: string | null }) {
  return (
    <nav aria-label="主選單" className="hidden flex-1 items-center gap-1 md:flex">
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = pathname !== null && isActivePath(pathname, href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm transition-all focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40",
              active
                ? "bg-accent-gradient font-bold shadow-[0_3px_0_var(--accent-shadow)]"
                : "font-medium text-foreground/80 hover:bg-card hover:text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

