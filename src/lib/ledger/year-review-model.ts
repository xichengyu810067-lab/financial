import type { Entry } from "./entries";
import { formatTWD } from "./format";
import { daysInYear, dayOfYear } from "./period";
import { isZero, round2, type IncomeStatement } from "./report-model";
import { REVIEW_DAYS, topExpenses, type ReviewPick } from "./review-model";
import type { Account } from "./types";

/**
 * 年度回顧（里程碑 12）：把一整年的損益表、交易與每月摘要整理成翻頁回顧要的內容。純函式，Vitest 可測。
 * 規則見 docs/milestone-12.md。
 */

/** 第一個有年度回顧的年份；2026 年只記了一個多月，不出 */
export const FIRST_REVIEW_YEAR = 2027;

export type YearCardKey = "total" | "top" | "categories" | "saved" | "album";

/** 預設順序（設定頁可調，見 PR C） */
export const YEAR_REVIEW_CARDS: readonly YearCardKey[] = ["total", "top", "categories", "saved", "album"];

export const YEAR_CARD_LABELS: Record<YearCardKey, string> = {
  total: "親愛的自己",
  top: "最貴的三筆",
  categories: "錢主要花在",
  saved: "這一年存下",
  album: "12 個月的相簿",
};

const CATEGORY_COUNT = 3;

export interface YearCategory {
  name: string;
  amount: number;
  /** 佔全年支出的整數 % */
  percent: number;
  /** 父類別顏色 token */
  color: string | null;
}

export interface YearMonth {
  /** YYYY-MM */
  month: string;
  expense: number;
}

export interface YearReview {
  year: number;
  /** 全年費用合計（與損益表相同） */
  total: number;
  /** 全年支出 ÷ 該年天數，四捨五入到元 */
  perDay: number;
  /** 前一年費用合計；前一年沒有年度回顧或沒有支出時為 null（不比較） */
  previous: number | null;
  /** total − previous；不比較時為 null */
  diff: number | null;
  top: ReviewPick[];
  categories: YearCategory[];
  /** 前三類以外的類別合計佔幾 %；沒有其他類別時為 null */
  otherPercent: number | null;
  /** 收入 − 支出（本期淨利）；負數 = 花的比賺的多 */
  saved: number;
  /** 有交易的日期有幾天（不含期初餘額） */
  daysRecorded: number;
  daysInYear: number;
  /** 第 i 天（1 月 1 日 = 0）有沒有記帳，長度 = daysInYear */
  recordedDays: boolean[];
  /** 1～12 月，每月支出；沒有資料的月份是 0 */
  months: YearMonth[];
}

/** 這一年有沒有年度回顧：≥ FIRST_REVIEW_YEAR，而且已經結束 */
export function hasYearReview(year: number, today: string): boolean {
  return year >= FIRST_REVIEW_YEAR && year < Number(today.slice(0, 4));
}

/** 今天這一頁要不要出現年度回顧：1/1～1/7 回傳去年（有年度回顧時），其餘回傳 null */
export function yearReviewFor(today: string): number | null {
  const month = Number(today.slice(5, 7));
  const day = Number(today.slice(8, 10));
  if (month !== 1 || day < 1 || day > REVIEW_DAYS) return null;
  const year = Number(today.slice(0, 4)) - 1;
  return hasYearReview(year, today) ? year : null;
}

interface MonthlyRow {
  /** YYYY-MM */
  month: string;
  expense: number;
}

interface BuildInput {
  year: number;
  /** buildIncomeStatement(今年, 前一年, accounts) 的結果 */
  statement: IncomeStatement;
  /** 全年的交易（含收入、轉帳、期初餘額） */
  entries: Entry[];
  /** monthly_summary 的結果 */
  monthly: MonthlyRow[];
  /** 從待確認匣確認入帳的固定支出交易 id；最貴三筆要排除 */
  recurringIds: ReadonlySet<string>;
  accounts: Account[];
}

export function buildYearReview({ year, statement, entries, monthly, recurringIds, accounts }: BuildInput): YearReview {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const days = daysInYear(start);
  const total = statement.expense.current;

  const comparable = year - 1 >= FIRST_REVIEW_YEAR && !isZero(statement.expense.previous);
  const previous = comparable ? statement.expense.previous : null;

  const lines = statement.expense.lines
    .filter((line) => line.current > 0)
    .slice()
    .sort((a, b) => b.current - a.current);
  const categories = isZero(total)
    ? []
    : lines.slice(0, CATEGORY_COUNT).map(
        (line): YearCategory => ({
          name: line.name,
          amount: line.current,
          percent: Math.round((line.current / total) * 100),
          color: line.color,
        }),
      );
  const other = round2(total - categories.reduce((sum, c) => sum + c.amount, 0));
  const otherPercent = categories.length > 0 && lines.length > CATEGORY_COUNT && other > 0 ? Math.round((other / total) * 100) : null;

  const recordedDays = Array.from({ length: days }, () => false);
  for (const e of entries) {
    if (e.kind === "opening" || e.entry_date < start || e.entry_date > end) continue;
    recordedDays[dayOfYear(e.entry_date) - 1] = true;
  }

  const byMonth = new Map(monthly.map((m) => [m.month, m.expense]));
  const months = Array.from({ length: 12 }, (_, i): YearMonth => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    return { month, expense: byMonth.get(month) ?? 0 };
  });

  return {
    year,
    total,
    perDay: Math.round(total / days),
    previous,
    diff: previous === null ? null : round2(total - previous),
    top: topExpenses({ entries, recurringIds, accounts, start, end }),
    categories,
    otherPercent,
    saved: statement.netCurrent,
    daysRecorded: recordedDays.filter(Boolean).length,
    daysInYear: days,
    recordedDays,
    months,
  };
}

/**
 * 要顯示的卡片順序：存的順序合法（剛好是五張的一種排列）就用它，否則用預設。
 * 這一年沒有支出時拿掉「最貴的三筆」與「錢主要花在」。
 */
export function resolveCardOrder(saved: readonly string[] | null | undefined, review: Pick<YearReview, "total">): YearCardKey[] {
  const order = savedCardOrder(saved);
  return isZero(review.total) ? order.filter((key) => key !== "top" && key !== "categories") : order;
}

/** 存在帳號的順序（profiles.year_review_order）轉成五張都在的順序；null 或不合法時用預設 */
export function savedCardOrder(saved: readonly string[] | null | undefined): YearCardKey[] {
  const valid =
    Array.isArray(saved) &&
    saved.length === YEAR_REVIEW_CARDS.length &&
    YEAR_REVIEW_CARDS.every((key) => saved.includes(key));
  return valid ? (saved as YearCardKey[]).slice() : [...YEAR_REVIEW_CARDS];
}

/** 設定頁的「往上」（-1）「往下」（+1）：跟相鄰那張交換；已經在最上或最下時不變 */
export function moveCard(order: readonly YearCardKey[], key: YearCardKey, direction: -1 | 1): YearCardKey[] {
  const next = order.slice();
  const from = next.indexOf(key);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** 跟預設順序一樣嗎 */
export function isDefaultCardOrder(order: readonly YearCardKey[]): boolean {
  return order.length === YEAR_REVIEW_CARDS.length && order.every((key, i) => key === YEAR_REVIEW_CARDS[i]);
}

/** 要存進帳號的值：跟預設一樣就存 null（之後預設順序若有調整，沒改過的人會跟著用新的） */
export function cardOrderToSave(order: readonly YearCardKey[]): YearCardKey[] | null {
  return isDefaultCardOrder(order) ? null : order.slice();
}

/** 相簿底下那一行（畫面與存成的圖片共用）：全年、存下或多花、記了幾天 */
export function albumSummaryParts(review: Pick<YearReview, "total" | "saved" | "daysRecorded">): string[] {
  return [
    `全年 ${formatTWD(review.total)}`,
    review.saved < 0 ? `多花 ${formatTWD(-review.saved)}` : `存下 ${formatTWD(review.saved)}`,
    `記了 ${review.daysRecorded} 天`,
  ];
}

/** 存成圖片的檔名 */
export function yearImageFileName(year: number): string {
  return `年度回顧-${year}.png`;
}
