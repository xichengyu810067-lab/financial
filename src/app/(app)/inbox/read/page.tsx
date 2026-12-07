import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ClientOnly } from "@/components/client-only";
import { Skeleton } from "@/components/ui/skeleton";
import { aiReadAllowed } from "@/lib/ai/access";
import { getSession } from "@/lib/auth/session";
import { ReadView } from "./read-view";

export const metadata: Metadata = { title: "讀截圖" };

export default function ReadScreenshotsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <ReadGate />
    </Suspense>
  );
}

/** 截圖 AI 讀取（里程碑 9）：白名單外的人當作這一頁不存在 */
async function ReadGate() {
  const session = await getSession();
  if (!aiReadAllowed(session?.user.id)) notFound();
  return (
    <ClientOnly fallback={<Skeleton className="h-96 w-full" />}>
      <ReadView />
    </ClientOnly>
  );
}
