import { Suspense } from "react";
import { ClientOnly } from "@/components/client-only";
import { SessionHydration } from "@/components/session-hydration";
import { Skeleton } from "@/components/ui/skeleton";
import { LedgerName } from "./ledger-name";
import { UserMenu } from "./user-menu";

/**
 * 頂欄上會讀登入者資料的小元件。外框是靜態預渲染的，這兩個各自包一層 Suspense 等伺服器抓好
 * 個人資料與帳本（getSession，同一次請求只查一次），再交給 TanStack Query，
 * 瀏覽器端就不用自己再查一次（里程碑 8 PR D）。
 */
export function SessionLedgerName() {
  const fallback = <Skeleton className="h-4 w-20" />;
  return (
    <Suspense fallback={fallback}>
      <SessionHydration>
        <ClientOnly fallback={fallback}>
          <LedgerName />
        </ClientOnly>
      </SessionHydration>
    </Suspense>
  );
}

export function SessionUserMenu() {
  const fallback = <Skeleton className="h-8 w-24 rounded-full" />;
  return (
    <Suspense fallback={fallback}>
      <SessionHydration>
        <ClientOnly fallback={fallback}>
          <UserMenu />
        </ClientOnly>
      </SessionHydration>
    </Suspense>
  );
}
