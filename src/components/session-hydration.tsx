import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { getSession } from "@/lib/auth/session";
import { keys } from "@/lib/ledger/keys";

/**
 * 把伺服器已經抓好的個人資料與帳本交給 TanStack Query，瀏覽器端的 useProfile／useLedger 直接有資料，
 * 不用再各發一次請求，其他查詢也不必等帳本回來才開始（里程碑 8 PR D）。
 * 鍵與資料形狀必須跟 src/lib/ledger/queries.ts 的 useProfile、useLedger 一致。
 * 放在 <Suspense> 內：會讀 cookie，而且 dehydrate 會讀目前時間，只能在請求時執行。
 */
export async function SessionHydration({ children }: { children: ReactNode }) {
  const session = await getSession();
  const queryClient = new QueryClient();
  if (session?.profile) {
    queryClient.setQueryData(keys.profile, { ...session.profile, email: session.user.email ?? null });
  }
  if (session && session.ledger !== undefined) {
    queryClient.setQueryData(keys.ledger, session.ledger);
  }
  return <HydrationBoundary state={dehydrate(queryClient)}>{children}</HydrationBoundary>;
}
