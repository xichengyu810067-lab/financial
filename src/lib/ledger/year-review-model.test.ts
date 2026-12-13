import { describe, expect, it } from "vitest";
import type { Entry } from "./entries";
import { buildIncomeStatement, type IncomeRow } from "./report-model";
import type { Account } from "./types";
import {
  albumSummaryParts,
  buildYearReview,
  cardOrderToSave,
  isDefaultCardOrder,
  moveCard,
  hasYearReview,
  resolveCardOrder,
  savedCardOrder,
  YEAR_REVIEW_CARDS,
  yearImageFileName,
  yearReviewFor,
} from "./year-review-model";

const account = (overrides: Partial<Account> & Pick<Account, "id" | "name" | "type">): Account => ({
  ledger_id: "L",
  parent_id: null,
  subtype: null,
  icon: null,
  color: null,
  is_system: false,
  is_archived: false,
  sort_order: 0,
  monthly_budget: null,
  tax_kind: null,
  created_at: "2026-01-01T00:00:00Z",
  ...overrides,
});

const entry = (overrides: Partial<Entry> & Pick<Entry, "id" | "amount">): Entry => ({
  ledger_id: "L",
  invoice_no: null,
  kind: "expense",
  entry_date: "2027-03-10",
  from_account_id: "cash",
  to_account_id: null,
  category_id: "shop",
  memo: null,
  created_by: "u",
  created_at: "2027-03-10T00:00:00Z",
  updated_at: "2027-03-10T00:00:00Z",
  ...overrides,
});

const row = (account_id: string, amount: number, type: "expense" | "revenue" = "expense", parent_id: string | null = null): IncomeRow => ({
  account_id,
  parent_id,
  name: account_id,
  type,
  icon: null,
  color: null,
  sort_order: 0,
  amount,
});

const accounts: Account[] = [
  account({ id: "salary", name: "薪水", type: "revenue", sort_order: 0 }),
  account({ id: "food", name: "飲食", type: "expense", color: "orange", sort_order: 1 }),
  account({ id: "lunch", name: "午餐", type: "expense", parent_id: "food", sort_order: 1 }),
  account({ id: "shop", name: "購物", type: "expense", color: "pink", sort_order: 2 }),
  account({ id: "fun", name: "娛樂", type: "expense", color: "violet", sort_order: 3 }),
  account({ id: "home", name: "居住", type: "expense", color: "amber", sort_order: 4 }),
];

describe("哪些年份有年度回顧", () => {
  it("2027 年起、而且已經結束的年份才有", () => {
    expect(hasYearReview(2026, "2027-06-01")).toBe(false);
    expect(hasYearReview(2027, "2027-12-31")).toBe(false);
    expect(hasYearReview(2027, "2028-01-01")).toBe(true);
    expect(hasYearReview(2028, "2030-05-01")).toBe(true);
  });

  it("今天這一頁只在 1/1～1/7 出現去年的年度回顧", () => {
    expect(yearReviewFor("2028-01-01")).toBe(2027);
    expect(yearReviewFor("2028-01-07")).toBe(2027);
    expect(yearReviewFor("2028-01-08")).toBeNull();
    expect(yearReviewFor("2028-02-03")).toBeNull();
  });

  it("2027-01-01 不出現 2026 年的回顧", () => {
    expect(yearReviewFor("2027-01-01")).toBeNull();
  });
});

describe("整理一年的回顧", () => {
  // 2027：飲食 60,000（含子類別午餐 10,000）、購物 48,000、居住 36,000、娛樂 6,000；收入 200,000
  // 2026：只記了一個多月，支出 2,489
  const statement = buildIncomeStatement(
    [row("salary", 200000, "revenue"), row("food", 50000), row("lunch", 10000, "expense", "food"), row("shop", 48000), row("home", 36000), row("fun", 6000)],
    [row("food", 2489)],
    accounts,
  );
  const entries = [
    entry({ id: "laptop", amount: 32900, memo: "筆電", entry_date: "2027-03-14" }),
    entry({ id: "rent", amount: 36000, category_id: "home", entry_date: "2027-01-05" }),
    entry({ id: "ticket", amount: 18000, memo: "  機票 ", category_id: "fun", entry_date: "2027-07-02" }),
    entry({ id: "fridge", amount: 9800, category_id: "shop", entry_date: "2027-10-20" }),
    entry({ id: "lunch1", amount: 120, category_id: "lunch", entry_date: "2027-03-14" }),
    entry({ id: "pay", amount: 200000, kind: "income", category_id: "salary", entry_date: "2027-12-31" }),
    entry({ id: "open", amount: 5000, kind: "opening", category_id: null, entry_date: "2027-01-01" }),
    entry({ id: "last-year", amount: 99999, entry_date: "2026-12-31" }),
  ];
  const monthly = [
    { month: "2027-01", expense: 40000 },
    { month: "2027-03", expense: 45000 },
    { month: "2027-12", expense: 8780 },
  ];
  const review = buildYearReview({ year: 2027, statement, entries, monthly, recurringIds: new Set(["rent"]), accounts });

  it("全年支出跟損益表一樣，每天平均除以 365 四捨五入", () => {
    expect(review.total).toBe(150000);
    expect(review.perDay).toBe(411);
    expect(review.daysInYear).toBe(365);
  });

  it("2027 年不跟 2026 年比", () => {
    expect(review.previous).toBeNull();
    expect(review.diff).toBeNull();
  });

  it("最貴三筆排除固定支出，備註去空白，沒有備註用類別名稱", () => {
    expect(review.top.map((p) => [p.id, p.label])).toEqual([
      ["laptop", "筆電"],
      ["ticket", "機票"],
      ["fridge", "購物"],
    ]);
  });

  it("錢主要花在：父類別合計前三，比例取整數，另外算其他類別", () => {
    expect(review.categories).toEqual([
      { name: "飲食", amount: 60000, percent: 40, color: "orange" },
      { name: "購物", amount: 48000, percent: 32, color: "pink" },
      { name: "居住", amount: 36000, percent: 24, color: "amber" },
    ]);
    expect(review.otherPercent).toBe(4);
  });

  it("存下等於本期淨利", () => {
    expect(review.saved).toBe(50000);
  });

  it("記了幾天：不同日期，不含期初餘額與別的年份", () => {
    // 1/5、3/14、7/2、10/20、12/31（期初餘額的 1/1 不算）
    expect(review.daysRecorded).toBe(5);
    expect(review.recordedDays).toHaveLength(365);
    expect(review.recordedDays[0]).toBe(false);
    expect(review.recordedDays[4]).toBe(true);
    expect(review.recordedDays[364]).toBe(true);
  });

  it("12 個月都有，沒資料的月份是 0", () => {
    expect(review.months).toHaveLength(12);
    expect(review.months[0]).toEqual({ month: "2027-01", expense: 40000 });
    expect(review.months[1]).toEqual({ month: "2027-02", expense: 0 });
    expect(review.months[11]).toEqual({ month: "2027-12", expense: 8780 });
  });
});

describe("跟前一年比", () => {
  it("2028 年起跟前一年比", () => {
    const statement = buildIncomeStatement([row("food", 1200)], [row("food", 1000)], accounts);
    const review = buildYearReview({ year: 2028, statement, entries: [], monthly: [], recurringIds: new Set(), accounts });
    expect(review.previous).toBe(1000);
    expect(review.diff).toBe(200);
    expect(review.daysInYear).toBe(366);
    expect(review.perDay).toBe(3);
  });

  it("前一年沒有支出就不比", () => {
    const statement = buildIncomeStatement([row("food", 1200)], [], accounts);
    const review = buildYearReview({ year: 2028, statement, entries: [], monthly: [], recurringIds: new Set(), accounts });
    expect(review.previous).toBeNull();
    expect(review.diff).toBeNull();
  });
});

describe("特殊情況", () => {
  it("不到三類就有幾類放幾類，也沒有其他類別", () => {
    const statement = buildIncomeStatement([row("food", 300), row("shop", 100)], [], accounts);
    const review = buildYearReview({ year: 2027, statement, entries: [], monthly: [], recurringIds: new Set(), accounts });
    expect(review.categories.map((c) => [c.name, c.percent])).toEqual([
      ["飲食", 75],
      ["購物", 25],
    ]);
    expect(review.otherPercent).toBeNull();
  });

  it("花的比賺的多時存下是負數", () => {
    const statement = buildIncomeStatement([row("salary", 1000, "revenue"), row("food", 1500)], [], accounts);
    const review = buildYearReview({ year: 2027, statement, entries: [], monthly: [], recurringIds: new Set(), accounts });
    expect(review.saved).toBe(-500);
  });

  it("沒有支出時沒有類別", () => {
    const statement = buildIncomeStatement([row("salary", 1000, "revenue")], [], accounts);
    const review = buildYearReview({ year: 2027, statement, entries: [], monthly: [], recurringIds: new Set(), accounts });
    expect(review.total).toBe(0);
    expect(review.categories).toEqual([]);
    expect(review.otherPercent).toBeNull();
  });
});

describe("卡片順序", () => {
  const some = { total: 100 };

  it("沒存過或存的不合法就用預設順序", () => {
    expect(resolveCardOrder(null, some)).toEqual([...YEAR_REVIEW_CARDS]);
    expect(resolveCardOrder(["album", "total"], some)).toEqual([...YEAR_REVIEW_CARDS]);
    expect(resolveCardOrder(["album", "album", "top", "categories", "saved"], some)).toEqual([...YEAR_REVIEW_CARDS]);
    expect(resolveCardOrder(["album", "total", "top", "categories", "oops"], some)).toEqual([...YEAR_REVIEW_CARDS]);
  });

  it("存的順序合法就照它", () => {
    const saved = ["album", "saved", "categories", "top", "total"];
    expect(resolveCardOrder(saved, some)).toEqual(saved);
  });

  it("這一年沒有支出時拿掉最貴三筆與錢主要花在", () => {
    expect(resolveCardOrder(null, { total: 0 })).toEqual(["total", "saved", "album"]);
  });
});

describe("相簿底下那一行與圖片檔名", () => {
  it("存下為正寫存下，為負寫多花", () => {
    expect(albumSummaryParts({ total: 186420, saved: 52300, daysRecorded: 212 })).toEqual(["全年 $186,420", "存下 $52,300", "記了 212 天"]);
    expect(albumSummaryParts({ total: 1500, saved: -500, daysRecorded: 3 })).toEqual(["全年 $1,500", "多花 $500", "記了 3 天"]);
  });

  it("檔名帶年份", () => {
    expect(yearImageFileName(2027)).toBe("年度回顧-2027.png");
  });
});

describe("設定頁調順序", () => {
  it("存的順序：合法就照用，null 或不合法用預設", () => {
    expect(savedCardOrder(["album", "total", "top", "categories", "saved"])).toEqual(["album", "total", "top", "categories", "saved"]);
    expect(savedCardOrder(null)).toEqual([...YEAR_REVIEW_CARDS]);
    expect(savedCardOrder(["album", "total"])).toEqual([...YEAR_REVIEW_CARDS]);
    expect(savedCardOrder(["album", "album", "top", "categories", "saved"])).toEqual([...YEAR_REVIEW_CARDS]);
  });

  it("往上、往下跟相鄰那張交換，到頂或到底不變", () => {
    const order = [...YEAR_REVIEW_CARDS];
    expect(moveCard(order, "album", -1)).toEqual(["total", "top", "categories", "album", "saved"]);
    expect(moveCard(order, "total", 1)).toEqual(["top", "total", "categories", "saved", "album"]);
    expect(moveCard(order, "total", -1)).toEqual(order);
    expect(moveCard(order, "album", 1)).toEqual(order);
    // 不改到傳進來的陣列
    expect(order).toEqual([...YEAR_REVIEW_CARDS]);
  });

  it("相簿連按四次往上就變第一張，顯示時也照這個順序", () => {
    let order = [...YEAR_REVIEW_CARDS];
    for (let i = 0; i < 4; i++) order = moveCard(order, "album", -1);
    expect(order[0]).toBe("album");
    expect(resolveCardOrder(order, { total: 100 })).toEqual(["album", "total", "top", "categories", "saved"]);
    expect(resolveCardOrder(order, { total: 0 })).toEqual(["album", "total", "saved"]);
  });

  it("跟預設一樣就存 null，否則存陣列", () => {
    expect(isDefaultCardOrder([...YEAR_REVIEW_CARDS])).toBe(true);
    expect(cardOrderToSave([...YEAR_REVIEW_CARDS])).toBeNull();
    const moved = moveCard(YEAR_REVIEW_CARDS, "saved", 1);
    expect(isDefaultCardOrder(moved)).toBe(false);
    expect(cardOrderToSave(moved)).toEqual(["total", "top", "categories", "album", "saved"]);
  });
});
