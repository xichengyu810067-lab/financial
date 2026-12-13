"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { fetchAllRows } from "./db";
import { keys } from "./keys";
import { monthRange, shiftMonth } from "./month";
import { buildIncomeStatement } from "./report-model";
import { useEntriesInRange, useIncomeStatement } from "./reports";
import { buildMonthReview, type MonthReview } from "./review-model";
import type { Account } from "./types";

/**
 * 從待確認匣確認入帳的固定支出交易 id。
 * 不依日期篩選：使用者確認後可能改過交易日期，待確認項目上的日期不一定跟著變；固定支出一年也才幾十筆。
 */
export function useRecurringEntryIds(ledgerId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: keys.inbox.recurringEntries(ledgerId ?? ""),
    enabled: Boolean(ledgerId) && enabled,
    queryFn: async (): Promise<Set<string>> => {
      const supabase = createClient();
      const rows = await fetchAllRows((start, end) =>
        supabase
          .from("inbox_items")
          .select("id, entry_ids")
          .eq("ledger_id", ledgerId!)
          .eq("source", "recurring")
          .eq("status", "confirmed")
          .order("id")
          .range(start, end),
      );
      return new Set(rows.flatMap((r) => r.entry_ids));
    },
  });
}

/** 一個月的回顧卡資料：本月與上月損益表、本月交易、固定支出的交易 id，都到齊才組出 review */
export function useMonthReview(ledgerId: string | undefined, month: string, accounts: Account[] | undefined, enabled = true) {
  const { start, end } = monthRange(month);
  const prev = monthRange(shiftMonth(month, -1));
  const currentQuery = useIncomeStatement(ledgerId, start, end, enabled);
  const previousQuery = useIncomeStatement(ledgerId, prev.start, prev.end, enabled);
  const entriesQuery = useEntriesInRange(ledgerId, start, end, enabled);
  const recurringQuery = useRecurringEntryIds(ledgerId, enabled);
  const queries = [currentQuery, previousQuery, entriesQuery, recurringQuery] as const;

  // 換月份時 useIncomeStatement 會先顯示上一個月的資料（keepPreviousData），回顧卡不能拿舊月份湊數
  const placeholder = currentQuery.isPlaceholderData || previousQuery.isPlaceholderData;
  const current = placeholder ? undefined : currentQuery.data;
  const previous = placeholder ? undefined : previousQuery.data;
  const entries = entriesQuery.data;
  const recurringIds = recurringQuery.data;

  const review = useMemo((): MonthReview | undefined => {
    if (!accounts || !current || !previous || !entries || !recurringIds) return undefined;
    return buildMonthReview({ month, statement: buildIncomeStatement(current, previous, accounts), entries, recurringIds, accounts });
  }, [month, accounts, current, previous, entries, recurringIds]);

  const failed = queries.find((q) => q.error && q.data === undefined);
  return {
    review,
    error: failed?.error ?? null,
    isFetching: queries.some((q) => q.isFetching),
    refetch: () => Promise.all(queries.map((q) => q.refetch())),
  };
}
