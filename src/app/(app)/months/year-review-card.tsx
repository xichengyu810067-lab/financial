"use client";

import { useState } from "react";
import { LoadError } from "@/components/load-error";
import { YearStory } from "@/components/journal/year-story";
import { Skeleton } from "@/components/ui/skeleton";
import { readDismissedYearReview, writeDismissedYearReview } from "@/lib/ledger/preferences";
import { useProfile } from "@/lib/ledger/queries";
import type { Account } from "@/lib/ledger/types";
import { useYearReview } from "@/lib/ledger/year-review";
import { resolveCardOrder, yearReviewFor } from "@/lib/ledger/year-review-model";

interface YearReviewCardProps {
  ledgerId: string;
  year: number;
  accounts: Account[];
  onDismiss?: () => void;
}

/** 年度回顧的資料與載入狀態；翻頁本身在 YearStory。載入失敗只影響這張卡，不拖垮整頁 */
export function YearReviewCard({ ledgerId, year, accounts, onDismiss }: YearReviewCardProps) {
  const { review, error, isFetching, refetch } = useYearReview(ledgerId, year, accounts);
  // 順序存在帳號（設定頁調）；個人資料讀不到時不擋回顧，用預設順序
  const profile = useProfile();
  if (error) return <LoadError title="年度回顧載入失敗" error={error} retrying={isFetching} onRetry={() => void refetch()} />;
  if (!review || profile.isPending) return <Skeleton className="h-[30rem] w-full rounded-[10px]" />;
  const order = resolveCardOrder(profile.data?.year_review_order, review);
  return <YearStory key={year} review={review} order={order} onDismiss={onDismiss} />;
}

/** 今天這一頁：1/1～1/7 顯示去年的年度回顧，按「收起」記在這台裝置 */
export function TodayYearReviewCard({ ledgerId, today, accounts }: { ledgerId: string; today: string; accounts: Account[] }) {
  const year = yearReviewFor(today);
  const [dismissed, setDismissed] = useState(() => readDismissedYearReview(ledgerId));
  if (year === null || dismissed === String(year)) return null;
  const dismiss = () => {
    writeDismissedYearReview(ledgerId, year);
    setDismissed(String(year));
  };
  return <YearReviewCard ledgerId={ledgerId} year={year} accounts={accounts} onDismiss={dismiss} />;
}
