"use client";

import { useState } from "react";
import { MonthPostcard } from "@/components/journal/month-postcard";
import { LoadError } from "@/components/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { readDismissedReview, writeDismissedReview } from "@/lib/ledger/preferences";
import { useMonthReview } from "@/lib/ledger/review";
import { reviewMonthFor } from "@/lib/ledger/review-model";
import type { Account } from "@/lib/ledger/types";

interface MonthReviewCardProps {
  ledgerId: string;
  /** YYYY-MM */
  month: string;
  accounts: Account[];
  onDismiss?: () => void;
  monthHref?: string;
}

/** 回顧卡的資料與載入狀態；明信片本身在 MonthPostcard。載入失敗只影響這張卡，不拖垮整頁 */
export function MonthReviewCard({ ledgerId, month, accounts, onDismiss, monthHref }: MonthReviewCardProps) {
  const { review, error, isFetching, refetch } = useMonthReview(ledgerId, month, accounts);
  if (error) return <LoadError title="回顧卡載入失敗" error={error} retrying={isFetching} onRetry={() => void refetch()} />;
  if (!review) return <Skeleton className="h-[26rem] w-full rounded-[10px]" />;
  return <MonthPostcard review={review} onDismiss={onDismiss} monthHref={monthHref} />;
}

/** 今天這一頁：1～7 號顯示上個月的回顧卡，按「收起」記在這台裝置 */
export function TodayReviewCard({ ledgerId, today, accounts }: { ledgerId: string; today: string; accounts: Account[] }) {
  const month = reviewMonthFor(today);
  const [dismissed, setDismissed] = useState(() => readDismissedReview(ledgerId));
  if (!month || dismissed === month) return null;
  const dismiss = () => {
    writeDismissedReview(ledgerId, month);
    setDismissed(month);
  };
  return <MonthReviewCard ledgerId={ledgerId} month={month} accounts={accounts} onDismiss={dismiss} monthHref={`/months/${month}`} />;
}
