"use client";

import Link from "next/link";
import { Camera, ChevronLeft, ChevronRight, Download, Printer, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useEntrySheet } from "@/components/entry/entry-sheet-provider";
import { Button } from "@/components/ui/button";
import type { Entry } from "@/lib/ledger/entries";
import { formatTWD } from "@/lib/ledger/format";
import { useEntriesInRange } from "@/lib/ledger/reports";
import { useEntryTaxes, useTaxPeople } from "@/lib/ledger/tax";
import {
  buildTaxReport,
  partialStartMonth,
  rocYear,
  taxCsvFileName,
  taxReportCsv,
  taxYearLabel,
  taxYearOptions,
  type TaxKindGroup,
  type TaxReport as TaxReportData,
} from "@/lib/ledger/tax-report-model";
import type { Account } from "@/lib/ledger/types";
import { cn } from "@/lib/utils";
import { EmptyReport, ReportError, ReportSkeleton } from "./report-table";
import { TaxPrintSheet } from "./tax-print-sheet";

interface TaxReportProps {
  ledgerId: string;
  accounts: Account[];
  startDate: string;
  today: string;
  year: number;
  onYearChange: (year: number) => void;
}

/** 把文字存成檔案下載 */
function downloadText(fileName: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 報表頁「報稅」分頁（里程碑 11 PR B）：選年份，最上面是划不划算，下面依項目、再依人列出每一筆。
 * 點一筆開記帳面板改項目或是誰的；可以下載 CSV 或列印（列印用另一份版面，見 tax-print-sheet）。
 */
export function TaxReport({ ledgerId, accounts, startDate, today, year, onYearChange }: TaxReportProps) {
  const entriesQuery = useEntriesInRange(ledgerId, `${year}-01-01`, `${year}-12-31`);
  const taxesQuery = useEntryTaxes(ledgerId);
  const peopleQuery = useTaxPeople(ledgerId);
  const { openEdit } = useEntrySheet();

  const years = taxYearOptions(today, startDate);
  const { title, detail } = taxYearLabel(year);
  const partialMonth = partialStartMonth(year, startDate);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon-lg" aria-label="上一年" disabled={year <= years[0]} onClick={() => onYearChange(year - 1)}>
          <ChevronLeft aria-hidden />
        </Button>
        <div className="min-w-0 text-center">
          <h2 className="text-lg font-bold">{title}</h2>
          <p className="text-xs text-muted-foreground">{detail}</p>
        </div>
        <Button variant="ghost" size="icon-lg" aria-label="下一年" disabled={year >= years[years.length - 1]} onClick={() => onYearChange(year + 1)}>
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </div>
  );

  const queries = [entriesQuery, taxesQuery, peopleQuery];
  if (queries.some((q) => q.error)) {
    return (
      <div className="grid gap-4">
        {header}
        <ReportError queries={queries} title="報稅清單載入失敗" />
      </div>
    );
  }
  if (!entriesQuery.data || !taxesQuery.data || !peopleQuery.data) {
    return (
      <div className="grid gap-4">
        {header}
        <ReportSkeleton />
      </div>
    );
  }

  const accountsById = new Map(accounts.map((a) => [a.id, a]));
  const report = buildTaxReport<Entry>({
    year,
    entries: entriesQuery.data,
    overrides: taxesQuery.data,
    accountsById,
    people: peopleQuery.data,
  });

  const download = () => {
    downloadText(taxCsvFileName(year), taxReportCsv(report), "text/csv;charset=utf-8");
    toast.success(`已下載 ${taxCsvFileName(year)}`);
  };

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {header}
        <div className="flex gap-2">
          <Button variant="outline" className="h-11" onClick={download}>
            <Download aria-hidden />
            下載 CSV
          </Button>
          <Button variant="outline" className="h-11" onClick={() => window.print()}>
            <Printer aria-hidden />
            列印
          </Button>
        </div>
      </div>

      {partialMonth !== null && (
        <p className="rounded-xl bg-muted px-3 py-2 text-sm">
          帳本 {partialMonth} 月才開始，{year} 年的清單不完整。
        </p>
      )}

      <Verdict report={report} />

      {report.groups.length === 0 ? (
        <EmptyReport text="這一年還沒有算進報稅的支出。" />
      ) : (
        <div className="grid gap-4">
          {report.groups.map((group) => (
            <KindGroup key={group.kind} group={group} onSelect={openEdit} />
          ))}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        報稅項目在<Link href="/categories" className="underline underline-offset-2">類別頁</Link>設定；單筆可以點開來改，
        是誰的在<Link href="/settings#tax-people" className="underline underline-offset-2">設定頁</Link>新增。金額與上限申報前請以國稅局當年度公告為準，
        國稅局查得到的扣除額資料不用附收據。
      </p>

      <TaxPrintSheet report={report} />
    </div>
  );
}

/** 划不划算：列舉合計和標準扣除額並排，大字寫哪個多 */
function Verdict({ report }: { report: TaxReportData }) {
  const { itemized, standard, verdict } = report;
  const tile = (label: string, value: number, hint: string, winner: boolean) => (
    <div className={cn("grid gap-0.5 rounded-xl border px-3 py-2", winner ? "border-primary bg-accent/50" : "border-line")}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl font-bold tabular-nums">{formatTWD(value)}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </div>
  );
  return (
    <section aria-labelledby="tax-verdict" className="grid gap-3 rounded-[18px] border-2 border-dashed border-line p-4">
      <h3 id="tax-verdict" className="text-sm font-bold text-muted-foreground">
        划不划算
      </h3>
      <p className="text-xl font-bold" aria-live="polite">
        {verdict.sentence}
      </p>
      {verdict.shortfall && <p className="-mt-2 text-sm text-muted-foreground">{verdict.shortfall}</p>}
      <div className="grid grid-cols-2 gap-3">
        {tile("列舉合計", itemized, `${report.lineCount} 筆，已套上限`, verdict.better === "itemized")}
        {tile("標準扣除額", standard.amount, standard.married ? "有配偶" : "單身", verdict.better === "standard")}
      </div>
      {!standard.announced && (
        <p className="text-xs text-muted-foreground">
          {rocYear(report.year)} 年度的標準扣除額還沒公告，先用 {standard.rocYear} 年度的金額。
        </p>
      )}
    </section>
  );
}

function KindGroup({ group, onSelect }: { group: TaxKindGroup<Entry>; onSelect: (entry: Entry) => void }) {
  const capped = group.deductible !== group.total;
  return (
    <section aria-label={group.label} className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-line pb-1">
        <h3 className="font-bold">{group.label}</h3>
        <p className="text-sm tabular-nums">
          <span className="font-bold">{formatTWD(group.total)}</span>
          {capped && <span className="text-muted-foreground">，可以扣 {formatTWD(group.deductible)}</span>}
        </p>
      </div>
      {group.capNotes.map((note) => (
        <p key={note} className="flex items-start gap-1.5 text-sm text-expense">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {note}
        </p>
      ))}
      <p className="text-xs text-muted-foreground">{group.reminder}</p>
      {group.people.map((person) => (
        <div key={person.personId ?? "self"} className="grid gap-0.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium">
              {person.name}
              {person.personId !== null && <span className="text-muted-foreground">（{person.relationLabel}）</span>}
            </span>
            <span className="tabular-nums text-muted-foreground">
              小計 {formatTWD(person.total)}
              {person.overCap && `，算 ${formatTWD(person.deductible)}`}
            </span>
          </div>
          <ul className="grid">
            {person.lines.map((line) => {
              const name = line.entry.memo || line.categoryName;
              const date = `${Number(line.entry.entry_date.slice(5, 7))}/${Number(line.entry.entry_date.slice(8, 10))}`;
              return (
                <li key={line.entry.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(line.entry)}
                    aria-label={`${date} ${name} ${formatTWD(Number(line.entry.amount))}${line.hasReceipt ? "，有收據照片" : ""}`}
                    className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-muted focus-visible:bg-muted"
                  >
                    <span className="w-11 shrink-0 text-xs text-muted-foreground tabular-nums">{date}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{name}</span>
                      {line.entry.memo && <span className="block truncate text-xs text-muted-foreground">{line.categoryName}</span>}
                    </span>
                    {line.hasReceipt && <Camera className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                    <span className="shrink-0 text-sm font-bold tabular-nums">{formatTWD(Number(line.entry.amount))}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}
