import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientOnly } from "@/components/client-only";
import { Skeleton } from "@/components/ui/skeleton";
import { aiReadAllowed } from "@/lib/ai/access";
import { getSession } from "@/lib/auth/session";
import { SettingsView } from "./settings-view";

export const metadata: Metadata = { title: "設定" };

export default function SettingsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Settings />
    </Suspense>
  );
}

// AI 讀截圖的用量卡只給白名單裡的人；讀 cookie 放在這一頁自己的 <Suspense> 裡
async function Settings() {
  const session = await getSession();
  return (
    <ClientOnly fallback={<Skeleton className="h-96 w-full" />}>
      <SettingsView aiRead={aiReadAllowed(session?.user.id)} />
    </ClientOnly>
  );
}
