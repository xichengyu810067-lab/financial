"use client";

import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { useAiUsageThisMonth } from "@/lib/ai/read-client";

/** 截圖 AI 讀取的本月用量（里程碑 9）：沒有花費上限，這張卡讓使用者自己看花了多少 */
export function AiUsageCard() {
  const { data, isError } = useAiUsageThisMonth(true);
  const usd = data ? (data.usd > 0 && data.usd < 0.01 ? "不到 0.01" : data.usd.toFixed(2)) : "";
  const text = isError ? "用量暫時查不到" : !data ? "查詢中…" : `本月 ${data.images} 張，約 US$${usd}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>AI 讀截圖</CardTitle>
        <CardDescription aria-live="polite">{text}</CardDescription>
        <CardDescription>依讀取時記下的用量估算（Claude Opus 5.5），實際金額以 Anthropic 帳單為準。</CardDescription>
      </CardHeader>
      <CardFooter>
        <Link href="/inbox/read" className={buttonVariants({ variant: "outline", size: "sm" })}>
          讀截圖
        </Link>
      </CardFooter>
    </Card>
  );
}
