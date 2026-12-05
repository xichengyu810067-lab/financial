import "server-only";

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

/**
 * 這次請求的登入者、個人資料與帳本，伺服器端一次抓好。
 * 用 React cache 讓同一次渲染裡的多個地方（頁面守門、頂欄、使用者選單）共用同一份結果。
 * 呼叫它的 Server Component 必須放在 <Suspense> 內（會讀 cookie）。
 */
export const getSession = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const [profile, ledger] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
    // 跟瀏覽器端 useLedger 同一個查詢：MVP 每人一本，取最早建立的
    supabase.from("ledgers").select("*").order("created_at", { ascending: true }).limit(1).maybeSingle(),
  ]);
  return {
    user,
    profile: profile.error ? null : profile.data,
    // 失敗時不帶給瀏覽器，讓頁面自己查並顯示錯誤
    ledger: ledger.error ? undefined : ledger.data,
  };
});

export type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
