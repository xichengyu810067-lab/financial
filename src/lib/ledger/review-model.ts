import type { Entry } from "./entries";
import { DEFAULT_EXPENSE_COLOR } from "./colors";
import { formatTWD } from "./format";
import { monthRange, shiftMonth } from "./month";
import { isZero, round2, type IncomeStatement } from "./report-model";
import type { Account } from "./types";

/**
 * 月底回顧卡（里程碑 10）：把一個月的損益表與交易整理成明信片要的內容。純函式，Vitest 可測。
 * 規則見 docs/milestone-10.md。
 */

/** 下個月的前幾天，今天這一頁會出現上個月的回顧卡 */
export const REVIEW_DAYS = 7;
const TOP_COUNT = 3;
const CHANGE_COUNT = 2;

export interface ReviewPick {
  id: string;
  date: string;
  amount: number;
  /** 備註，沒有就用類別名稱（太長由畫面依寬度截斷） */
  label: string;
  /** 類別顏色 token（例如 "orange"），拍立得底色用 */
  color: string | null;
}

export interface ReviewChange {
  name: string;
  /** 本月 − 上月；正 = 多花 */
  amount: number;
}

export interface MonthReview {
  /** YYYY-MM */
  month: string;
  /** 本月費用合計（與損益表相同） */
  total: number;
  /** 上月費用合計；上月沒有任何支出時為 null（不比較） */
  previous: number | null;
  /** total − previous；不比較時為 null */
  diff: number | null;
  top: ReviewPick[];
  /** 變化最大的兩個父類別；不比較時為空 */
  changes: ReviewChange[];
  /** 署名用的「M/D」，D = 該月最後一天 */
  signDay: string;
}

/** 今天要不要在今天這一頁出現回顧卡：1～7 號回傳上個月（YYYY-MM），其餘回傳 null */
export function reviewMonthFor(today: string): string | null {
  const day = Number(today.slice(8, 10));
  return day >= 1 && day <= REVIEW_DAYS ? shiftMonth(today.slice(0, 7), -1) : null;
}

interface BuildInput {
  month: string;
  /** buildIncomeStatement(本月, 上月, accounts) 的結果 */
  statement: IncomeStatement;
  /** 本月的交易（含收入、轉帳；這裡只取支出） */
  entries: Entry[];
  /** 從待確認匣確認入帳的固定支出交易 id；最大三筆要排除 */
  recurringIds: ReadonlySet<string>;
  accounts: Account[];
}

/**
 * 拍立得的底色。新增支出類別時顏色預設是灰色（DEFAULT_EXPENSE_COLOR），子類別多半沒改，
 * 所以子類別是灰色或沒有顏色時用上層類別的顏色；子類別自己選了別的顏色就用自己的。
 */
function pickColor(category: Account | undefined, parent: Account | undefined): string | null {
  const own = category?.color ?? null;
  if (parent?.color && (own === null || own === DEFAULT_EXPENSE_COLOR)) return parent.color;
  return own;
}

interface TopInput {
  entries: Entry[];
  recurringIds: ReadonlySet<string>;
  accounts: Account[];
  /** 期間起日（含） */
  start: string;
  /** 期間迄日（含） */
  end: string;
}

/**
 * 期間內最大的三筆支出（月底卡與年度回顧共用）：排除固定支出，依金額由大到小，同金額取日期早的。
 * 拍立得上的字是備註，沒有就用類別名稱；底色見 pickColor。
 */
export function topExpenses({ entries, recurringIds, accounts, start, end }: TopInput): ReviewPick[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return entries
    .filter((e) => e.kind === "expense" && e.entry_date >= start && e.entry_date <= end && !recurringIds.has(e.id))
    .slice()
    .sort((a, b) => b.amount - a.amount || a.entry_date.localeCompare(b.entry_date) || a.created_at.localeCompare(b.created_at))
    .slice(0, TOP_COUNT)
    .map((e): ReviewPick => {
      const category = e.category_id ? byId.get(e.category_id) : undefined;
      const parent = category?.parent_id ? byId.get(category.parent_id) : undefined;
      const memo = e.memo?.trim();
      return {
        id: e.id,
        date: e.entry_date,
        amount: e.amount,
        label: memo || category?.name || "支出",
        color: pickColor(category, parent),
      };
    });
}

export function buildMonthReview({ month, statement, entries, recurringIds, accounts }: BuildInput): MonthReview {
  const { start, end } = monthRange(month);
  const total = statement.expense.current;
  const previous = isZero(statement.expense.previous) ? null : statement.expense.previous;
  const top = topExpenses({ entries, recurringIds, accounts, start, end });

  // 這個月沒有支出時標題寫「沒有記到支出」、不比較，類別變化那一句也不寫，免得前後矛盾
  const changes =
    previous === null || isZero(total)
      ? []
      : statement.expense.lines
          .map((line): ReviewChange => ({ name: line.name, amount: round2(line.current - line.previous) }))
          .filter((c) => !isZero(c.amount))
          .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
          .slice(0, CHANGE_COUNT);

  return {
    month,
    total,
    previous,
    diff: previous === null ? null : round2(total - previous),
    top,
    changes,
    signDay: `${Number(end.slice(5, 7))}/${Number(end.slice(8, 10))}`,
  };
}

export type HeadlineTone = "more" | "less" | "same" | "plain" | "empty";

export interface Headline {
  /** 第一行，例如「這個月比上個月」 */
  lead: string;
  /** 第二行的動詞，例如「少花了」；沒有就是空字串 */
  verb: string;
  /** 第二行的金額，例如「$2,150」；沒有就是 null */
  amount: string | null;
  tone: HeadlineTone;
}

/** 明信片的主句：多花、少花、一樣、不比較（上月沒支出）、這個月沒支出 */
export function headlineOf(review: Pick<MonthReview, "total" | "diff">): Headline {
  if (isZero(review.total)) return { lead: "這個月", verb: "沒有記到支出", amount: null, tone: "empty" };
  if (review.diff === null) return { lead: "這個月", verb: "花了", amount: formatTWD(review.total), tone: "plain" };
  if (isZero(review.diff)) return { lead: "這個月跟上個月", verb: "花得一樣多", amount: null, tone: "same" };
  return {
    lead: "這個月比上個月",
    verb: review.diff > 0 ? "多花了" : "少花了",
    amount: formatTWD(Math.abs(review.diff)),
    tone: review.diff > 0 ? "more" : "less",
  };
}

/** 「飲食多了 $1,320，購物少了 $2,600」；沒有變化回傳 null */
export function changeSentence(changes: ReviewChange[]): string | null {
  if (changes.length === 0) return null;
  return changes.map((c) => `${c.name}${c.amount > 0 ? "多了" : "少了"} ${formatTWD(Math.abs(c.amount))}`).join("，");
}
