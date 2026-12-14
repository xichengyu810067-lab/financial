import { formatTWD } from "./format";
import {
  effectiveTaxKind,
  SELF_LABEL,
  TAX_KIND_LABELS,
  TAX_KINDS,
  TAX_RELATION_LABELS,
  type EntryTax,
  type TaxKind,
  type TaxPerson,
} from "./tax-model";
import type { Account } from "./types";

/**
 * 報表頁「報稅」分頁的純函式（里程碑 11 PR B）。docs/milestone-11.md 的「划不划算」「報稅分頁」。
 * 金額與上限申報前要以國稅局當年度公告為準；畫面與 CSV 都會寫明。
 */

/** 人身保險費：每位被保險人每年最多扣 2.4 萬 */
export const INSURANCE_CAP_PER_PERSON = 24_000;
/** 購屋借款利息：每戶每年最多扣 30 萬（申報時還要先減掉儲蓄投資特別扣除額） */
export const MORTGAGE_INTEREST_CAP = 300_000;
/** 一般捐贈：最多到綜合所得總額的 20%（所得稅法第 17 條；對政府的捐獻不受限制） */
export const DONATION_RATE_CAP = 0.2;

/**
 * 標準扣除額，key 是民國年度。新年度公告後在這裡加一列。
 * 115 年度：財政部公告（中央社轉述），單身 13.6 萬、有配偶 27.2 萬。
 */
export const STANDARD_DEDUCTIONS: Record<number, { single: number; married: number }> = {
  115: { single: 136_000, married: 272_000 },
};

/** 西元年 → 民國年度 */
export const rocYear = (year: number) => year - 1911;

/** 「2027 年的帳（116 年度，2028 年 5 月申報）」的三個部分 */
export function taxYearLabel(year: number) {
  return { title: `${year} 年的帳`, detail: `${rocYear(year)} 年度，${year + 1} 年 5 月申報` };
}

/** 1～5 月打開時看去年（正在報稅的那一年），6～12 月看今年；不早於帳本開始那年 */
export function defaultTaxYear(today: string, startDate: string): number {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const wanted = month <= 5 ? year - 1 : year;
  return Math.min(year, Math.max(wanted, Number(startDate.slice(0, 4))));
}

/** 可以選的年份：帳本開始那年到今年 */
export function taxYearOptions(today: string, startDate: string): number[] {
  const last = Number(today.slice(0, 4));
  const first = Math.min(last, Number(startDate.slice(0, 4)));
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** 帳本是這一年年中才開始的話，回傳開始的月份（清單不完整） */
export function partialStartMonth(year: number, startDate: string): number | null {
  if (Number(startDate.slice(0, 4)) !== year) return null;
  const month = Number(startDate.slice(5, 7));
  const day = Number(startDate.slice(8, 10));
  return month === 1 && day === 1 ? null : month;
}

export interface StandardDeduction {
  amount: number;
  married: boolean;
  /** 用的是哪一年度的金額 */
  rocYear: number;
  /** false：這一年度還沒公告，先用最近一年的金額 */
  announced: boolean;
}

/** 這一年的標準扣除額；還沒公告就用最近已知的年度 */
export function standardDeduction(year: number, married: boolean): StandardDeduction {
  const wanted = rocYear(year);
  const known = Object.keys(STANDARD_DEDUCTIONS).map(Number).sort((a, b) => a - b);
  const used = STANDARD_DEDUCTIONS[wanted] ? wanted : (known.filter((y) => y <= wanted).at(-1) ?? known[0]);
  const row = STANDARD_DEDUCTIONS[used];
  return { amount: married ? row.married : row.single, married, rocYear: used, announced: used === wanted };
}

/** 報稅清單要的交易欄位（entries 的一部分） */
export interface TaxEntryInput {
  id: string;
  kind: string;
  entry_date: string;
  amount: number;
  category_id: string | null;
  memo: string | null;
}

export interface TaxLine<E extends TaxEntryInput = TaxEntryInput> {
  entry: E;
  kind: TaxKind;
  personId: string | null;
  categoryName: string;
  /** 有沒有收據照片（PR C） */
  hasReceipt: boolean;
}

export interface TaxPersonGroup<E extends TaxEntryInput = TaxEntryInput> {
  /** null＝本人 */
  personId: string | null;
  name: string;
  /** 本人、配偶、家人 */
  relationLabel: string;
  lines: TaxLine<E>[];
  total: number;
  /** 保險費超過每人上限時，這個人只算到上限 */
  deductible: number;
  overCap: boolean;
}

export interface TaxKindGroup<E extends TaxEntryInput = TaxEntryInput> {
  kind: TaxKind;
  label: string;
  people: TaxPersonGroup<E>[];
  total: number;
  /** 套上限之後可以扣的金額 */
  deductible: number;
  /** 超過上限的提示，例如「爸爸的保險費 $31,000，只能算 $24,000」 */
  capNotes: string[];
  /** 這一項一定要知道的事（不管有沒有超過上限） */
  reminder: string;
}

export interface TaxVerdict {
  better: "itemized" | "standard";
  /** 多的那一邊比另一邊多多少 */
  diff: number;
  /** 主句：「用標準扣除比較多，多 $X」 */
  sentence: string;
  /** 標準扣除比較多時：「列舉還差 $X 才划算」 */
  shortfall: string | null;
}

export interface TaxReport<E extends TaxEntryInput = TaxEntryInput> {
  year: number;
  groups: TaxKindGroup<E>[];
  lineCount: number;
  itemized: number;
  standard: StandardDeduction;
  verdict: TaxVerdict;
  /** 帳本這一年的收入合計（估捐贈上限用） */
  revenue: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (values: number[]) => round2(values.reduce((s, v) => s + v, 0));

const REMINDERS: Record<TaxKind, string> = {
  medical: "保險已經給付的部分不能扣；要付給健保特約或公立醫院診所",
  insurance: `每位被保險人每年最多 ${formatTWD(INSURANCE_CAP_PER_PERSON)}`,
  nhi: "健保費（含補充保費）全額可扣，沒有上限",
  donation: "上限用帳本收入估：收入合計的 20%；對政府的捐獻不受限制",
  mortgage_interest: "只限自用住宅，每戶最多 30 萬；申報時要先減掉存款利息",
  disaster: "要在災後 30 日內報國稅局、取得損失證明；保險理賠的部分不能扣",
};

function categoryLabel(categoryId: string | null, accountsById: Map<string, Account>): string {
  const category = categoryId ? accountsById.get(categoryId) : undefined;
  if (!category) return "未分類";
  const parent = category.parent_id ? accountsById.get(category.parent_id) : undefined;
  return parent ? `${parent.name} › ${category.name}` : category.name;
}

export function verdictOf(itemized: number, standard: number): TaxVerdict {
  const diff = round2(Math.abs(itemized - standard));
  if (itemized > standard) {
    return { better: "itemized", diff, sentence: `列舉比較多，多 ${formatTWD(diff)}`, shortfall: null };
  }
  return {
    better: "standard",
    diff,
    sentence: diff === 0 ? "兩個一樣多，用標準扣除就好" : `用標準扣除比較多，多 ${formatTWD(diff)}`,
    shortfall: diff === 0 ? null : `列舉還差 ${formatTWD(diff)} 才划算`,
  };
}

/**
 * 整理一年的報稅清單：只算支出，依項目分組、項目底下依人分組，套上每一項的上限，再跟標準扣除額比。
 * entries 可以是整年所有交易（收入用來估捐贈上限），日期不在這一年的會略過。
 */
export function buildTaxReport<E extends TaxEntryInput>(input: {
  year: number;
  entries: readonly E[];
  overrides: Map<string, EntryTax>;
  accountsById: Map<string, Account>;
  people: readonly TaxPerson[];
}): TaxReport<E> {
  const { year, overrides, accountsById, people } = input;
  const prefix = `${year}-`;
  const entries = input.entries.filter((e) => e.entry_date.startsWith(prefix));
  const revenue = sum(entries.filter((e) => e.kind === "income").map((e) => Number(e.amount)));
  const married = people.some((p) => p.relation === "spouse");
  const peopleById = new Map(people.map((p) => [p.id, p]));
  // 本人最前面，接著照設定頁的順序（配偶第一），找不到的放最後
  const personOrder = (id: string | null) => {
    if (id === null) return -1;
    const index = people.findIndex((p) => p.id === id);
    return index === -1 ? people.length : index;
  };

  const lines: TaxLine<E>[] = [];
  for (const entry of entries) {
    const override = overrides.get(entry.id);
    const kind = effectiveTaxKind(entry, override, accountsById);
    if (!kind) continue;
    lines.push({
      entry,
      kind,
      personId: override?.person_id ?? null,
      categoryName: categoryLabel(entry.category_id, accountsById),
      hasReceipt: Boolean(override?.receipt_path),
    });
  }
  lines.sort((a, b) => a.entry.entry_date.localeCompare(b.entry.entry_date) || a.entry.id.localeCompare(b.entry.id));

  const groups: TaxKindGroup<E>[] = [];
  for (const kind of TAX_KINDS) {
    const ofKind = lines.filter((l) => l.kind === kind);
    if (ofKind.length === 0) continue;
    const personIds = [...new Set(ofKind.map((l) => l.personId))].sort((a, b) => personOrder(a) - personOrder(b));
    const capNotes: string[] = [];
    const groupPeople = personIds.map((personId): TaxPersonGroup<E> => {
      const person = personId ? peopleById.get(personId) : undefined;
      const name = personId === null ? SELF_LABEL : (person?.name ?? "其他");
      const personLines = ofKind.filter((l) => l.personId === personId);
      const total = sum(personLines.map((l) => Number(l.entry.amount)));
      const overCap = kind === "insurance" && total > INSURANCE_CAP_PER_PERSON;
      if (overCap) {
        capNotes.push(`${name}的保險費 ${formatTWD(total)}，只能算 ${formatTWD(INSURANCE_CAP_PER_PERSON)}`);
      }
      return {
        personId,
        name,
        relationLabel: personId === null ? SELF_LABEL : person ? TAX_RELATION_LABELS[person.relation] : "",
        lines: personLines,
        total,
        deductible: overCap ? INSURANCE_CAP_PER_PERSON : total,
        overCap,
      };
    });

    const total = sum(groupPeople.map((p) => p.total));
    let deductible = sum(groupPeople.map((p) => p.deductible));
    if (kind === "donation") {
      const cap = round2(revenue * DONATION_RATE_CAP);
      if (deductible > cap) {
        capNotes.push(
          revenue > 0
            ? `捐贈 ${formatTWD(total)}，估計只能算 ${formatTWD(cap)}（收入 ${formatTWD(revenue)} 的 20%）`
            : "帳本這一年沒有記收入，捐贈上限估不出來，先算 $0",
        );
        deductible = cap;
      }
    }
    if (kind === "mortgage_interest" && deductible > MORTGAGE_INTEREST_CAP) {
      capNotes.push(`購屋借款利息 ${formatTWD(total)}，只能算 ${formatTWD(MORTGAGE_INTEREST_CAP)}`);
      deductible = MORTGAGE_INTEREST_CAP;
    }
    groups.push({ kind, label: TAX_KIND_LABELS[kind], people: groupPeople, total, deductible, capNotes, reminder: REMINDERS[kind] });
  }

  const itemized = sum(groups.map((g) => g.deductible));
  const standard = standardDeduction(year, married);
  return { year, groups, lineCount: lines.length, itemized, standard, verdict: verdictOf(itemized, standard.amount), revenue };
}

/** CSV 的一格：有逗號、引號、換行就加引號；開頭是 = + - @ 的文字前面加 '，避免 Excel 當成公式 */
function csvCell(value: string | number): string {
  if (typeof value === "number") return String(round2(value));
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * 下載用的 CSV：UTF-8 加 BOM、CRLF 換行，Excel 和 Numbers 打開中文不會亂碼。
 * 三段：每一筆、每一項的小計與上限、列舉與標準扣除的比較。
 */
export function taxReportCsv(report: TaxReport): string {
  const { title, detail } = taxYearLabel(report.year);
  const rows: (string | number)[][] = [
    ["報稅清單", `${title}（${detail}）`],
    ["說明", "金額與上限申報前請以國稅局當年度公告為準"],
    [],
    ["項目", "是誰的", "日期", "類別", "備註", "金額", "收據照片"],
  ];
  for (const group of report.groups) {
    for (const person of group.people) {
      for (const line of person.lines) {
        rows.push([
          group.label,
          person.name,
          line.entry.entry_date,
          line.categoryName,
          line.entry.memo ?? "",
          Number(line.entry.amount),
          line.hasReceipt ? "有" : "",
        ]);
      }
    }
  }
  rows.push([], ["項目", "合計", "可以扣除", "提醒"]);
  for (const group of report.groups) {
    rows.push([group.label, group.total, group.deductible, [...group.capNotes, group.reminder].join("；")]);
  }
  const standardNote = `${report.standard.married ? "有配偶" : "單身"}，${report.standard.rocYear} 年度金額${report.standard.announced ? "" : `（${rocYear(report.year)} 年度還沒公告）`}`;
  rows.push(
    [],
    ["列舉合計", report.itemized],
    ["標準扣除額", report.standard.amount, standardNote],
    ["結果", [report.verdict.sentence, report.verdict.shortfall].filter(Boolean).join("；")],
  );
  return `﻿${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export const taxCsvFileName = (year: number) => `報稅清單-${year}.csv`;
