"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { throwIfFailed } from "@/lib/ledger/db";
import { todayISO } from "@/lib/ledger/format";
import { periodFromParams, periodToParams, type Period } from "@/lib/ledger/period";
import { useAccounts, useLedger } from "@/lib/ledger/queries";
import { defaultTaxYear, taxYearOptions } from "@/lib/ledger/tax-report-model";
import { hasYearReview } from "@/lib/ledger/year-review-model";
import { YearReviewCard } from "../months/year-review-card";
import { BalanceSheet } from "./balance-sheet";
import { CashFlow } from "./cash-flow";
import { DetailSheet } from "./detail-sheet";
import type { DetailRequest } from "./drill";
import { IncomeStatement } from "./income-statement";
import { PeriodPicker } from "./period-picker";
import { TaxReport } from "./tax-report";

const TABS = [
  { value: "income", label: "損益表" },
  { value: "balance", label: "資產負債表" },
  { value: "cashflow", label: "現金流量表" },
  { value: "tax", label: "報稅" },
] as const;

type ReportTab = (typeof TABS)[number]["value"];

const isTab = (value: string | null): value is ReportTab => TABS.some((t) => t.value === value);

/** 每張報表放在一張白卡上 */
const PANEL = "mt-5 rounded-[18px] bg-card p-5 shadow-paper ring-1 ring-border";

/**
 * 報表頁：分頁與期間都放在網址（?tab=&preset=&from=&to=），重新整理或分享連結都能回到同一張表。
 * 「報稅」分頁不看期間，用自己的年份（?tab=tax&year=）。
 * 點任一列會開右側明細面板；面板裡點交易再開記帳面板編輯，存檔後報表與明細一起重算。
 */
export function ReportsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const today = todayISO();
  const tabParam = searchParams.get("tab");
  const tab: ReportTab = isTab(tabParam) ? tabParam : "income";
  const period = periodFromParams(
    { preset: searchParams.get("preset"), from: searchParams.get("from"), to: searchParams.get("to") },
    today,
  );

  const ledgerQuery = useLedger();
  const { data: ledger } = ledgerQuery;
  const ledgerId = ledger?.id;
  const accountsQuery = useAccounts(ledgerId);
  const { data: accounts } = accountsQuery;

  const [detail, setDetail] = useState<DetailRequest | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const navigate = (nextTab: ReportTab, nextPeriod: Period, taxYear?: number) => {
    const params = new URLSearchParams(
      nextTab === "tax" ? { tab: nextTab, ...(taxYear ? { year: String(taxYear) } : {}) } : { tab: nextTab, ...periodToParams(nextPeriod) },
    );
    router.replace(`/reports?${params.toString()}`);
  };

  const openDetail = (request: DetailRequest) => {
    setDetail(request);
    setDetailOpen(true);
  };

  throwIfFailed(ledgerQuery, accountsQuery);
  if (!ledgerId || !accounts) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-96 w-full rounded-[18px]" />
      </div>
    );
  }

  const reportProps = { ledgerId, accounts, period, onDrill: openDetail };
  // 報稅年份：網址沒指定（或超出範圍）時，1～5 月看去年、6～12 月看今年
  const startDate = ledger?.start_date ?? today;
  const yearParam = Number(searchParams.get("year"));
  const taxYear = taxYearOptions(today, startDate).includes(yearParam) ? yearParam : defaultTaxYear(today, startDate);
  // 選「年」看已結束的年份時，頂端放年度回顧（2026 年不出，見 docs/milestone-12.md）
  const periodYear = Number(period.from.slice(0, 4));
  const reviewYear = period.preset === "year" && hasYearReview(periodYear, today) ? periodYear : null;

  return (
    <>
      <PageHeader title="報表" description="日、週、月、季、年都能看；每張報表上方是圖，點任一列可以看到背後的交易。" />

      <div className="grid gap-4">
        {tab !== "tax" && <PeriodPicker period={period} today={today} onChange={(next) => navigate(tab, next)} />}

        {tab !== "tax" && reviewYear !== null && <YearReviewCard ledgerId={ledgerId} year={reviewYear} accounts={accounts} />}

        <Tabs value={tab} onValueChange={(value) => navigate(value as ReportTab, period)}>
          <TabsList aria-label="報表種類">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="income" className={PANEL}>
            <IncomeStatement {...reportProps} onChangePeriod={(next) => navigate(tab, next)} />
          </TabsContent>
          <TabsContent value="balance" className={PANEL}>
            <BalanceSheet {...reportProps} />
          </TabsContent>
          <TabsContent value="cashflow" className={PANEL}>
            <CashFlow {...reportProps} />
          </TabsContent>
          <TabsContent value="tax" className={PANEL}>
            <TaxReport
              ledgerId={ledgerId}
              accounts={accounts}
              startDate={startDate}
              today={today}
              year={taxYear}
              onYearChange={(next) => navigate("tax", period, next)}
            />
          </TabsContent>
        </Tabs>
      </div>

      <DetailSheet request={detail} open={detailOpen} onClose={() => setDetailOpen(false)} ledgerId={ledgerId} accounts={accounts} />
    </>
  );
}
