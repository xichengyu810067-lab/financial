"use client";

import { useMemo } from "react";
import { buildIncomeStatement } from "./report-model";
import { useEntriesInRange, useIncomeStatement, useMonthlySummary } from "./reports";
import { useRecurringEntryIds } from "./review";
import { buildYearReview, type YearReview } from "./year-review-model";
import type { Account } from "./types";

/** 一年的年度回顧資料：今年與前一年損益表、全年交易、每月摘要、固定支出的交易 id，都到齊才組出 review */
export function useYearReview(ledgerId: string | undefined, year: number, accounts: Account[] | undefined, enabled = true) {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const currentQuery = useIncomeStatement(ledgerId, start, end, enabled);
  const previousQuery = useIncomeStatement(ledgerId, `${year - 1}-01-01`, `${year - 1}-12-31`, enabled);
  const entriesQuery = useEntriesInRange(ledgerId, start, end, enabled);
  const monthlyQuery = useMonthlySummary(ledgerId, start, end, enabled);
  const recurringQuery = useRecurringEntryIds(ledgerId, enabled);
  const queries = [currentQuery, previousQuery, entriesQuery, monthlyQuery, recurringQuery] as const;

  // 報表頁換年份時，損益表與每月摘要會先顯示上一個年份的資料（keepPreviousData），不能拿舊年份湊數
  const placeholder = currentQuery.isPlaceholderData || previousQuery.isPlaceholderData || monthlyQuery.isPlaceholderData;
  const current = placeholder ? undefined : currentQuery.data;
  const previous = placeholder ? undefined : previousQuery.data;
  const monthly = placeholder ? undefined : monthlyQuery.data;
  const entries = entriesQuery.data;
  const recurringIds = recurringQuery.data;

  const review = useMemo((): YearReview | undefined => {
    if (!accounts || !current || !previous || !entries || !monthly || !recurringIds) return undefined;
    return buildYearReview({ year, statement: buildIncomeStatement(current, previous, accounts), entries, monthly, recurringIds, accounts });
  }, [year, accounts, current, previous, entries, monthly, recurringIds]);

  const failed = queries.find((q) => q.error && q.data === undefined);
  return {
    review,
    error: failed?.error ?? null,
    isFetching: queries.some((q) => q.isFetching),
    refetch: () => Promise.all(queries.map((q) => q.refetch())),
  };
}
