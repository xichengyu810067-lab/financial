import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientOnly } from "@/components/client-only";
import { Skeleton } from "@/components/ui/skeleton";
import { aiReadAllowed } from "@/lib/ai/access";
import { getSession } from "@/lib/auth/session";
import { InboxView } from "./inbox-view";

export const metadata: Metadata = { title: "待確認" };

export default function InboxPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Inbox />
    </Suspense>
  );
}

// 「讀截圖」只給白名單裡的人看到（名單在伺服器環境變數）；getSession 跟外框共用同一次查詢。
// 讀 cookie 放在這一頁自己的 <Suspense> 裡，切換頁面時才能先顯示骨架（Cache Components 的要求）
async function Inbox() {
  const session = await getSession();
  return (
    <ClientOnly fallback={<Skeleton className="h-96 w-full" />}>
      <InboxView aiRead={aiReadAllowed(session?.user.id)} />
    </ClientOnly>
  );
}
