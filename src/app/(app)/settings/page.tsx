import type { Metadata } from "next";
import { ClientOnly } from "@/components/client-only";
import { Skeleton } from "@/components/ui/skeleton";
import { aiReadAllowed } from "@/lib/ai/access";
import { getSession } from "@/lib/auth/session";
import { SettingsView } from "./settings-view";

export const metadata: Metadata = { title: "設定" };

export default async function SettingsPage() {
  const session = await getSession();
  return (
    <ClientOnly fallback={<Skeleton className="h-96 w-full" />}>
      <SettingsView aiRead={aiReadAllowed(session?.user.id)} />
    </ClientOnly>
  );
}
