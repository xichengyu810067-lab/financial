import { describe, expect, it } from "vitest";
import type { Entry } from "./entries";
import { buildIncomeStatement, type IncomeRow } from "./report-model";
import { buildMonthReview, changeSentence, headlineOf, reviewMonthFor } from "./review-model";
import type { Account } from "./types";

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
  entry_date: "2026-11-10",
  from_account_id: "cash",
  to_account_id: null,
  category_id: "shop",
  memo: null,
  created_by: "u",
  created_at: "2026-11-10T00:00:00Z",
  updated_at: "2026-11-10T00:00:00Z",
  ...overrides,
});

const row = (account_id: string, amount: number, parent_id: string | null = null): IncomeRow => ({
  account_id,
  parent_id,
  name: account_id,
  type: "expense",
  icon: null,
  color: null,
  sort_order: 0,
  amount,
});

const accounts: Account[] = [
  account({ id: "food", name: "飲食", type: "expense", color: "orange", sort_order: 1 }),
  account({ id: "lunch", name: "午餐", type: "expense", parent_id: "food", sort_order: 1 }),
  account({ id: "shop", name: "購物", type: "expense", color: "pink", sort_order: 2 }),
  account({ id: "fun", name: "娛樂", type: "expense", color: "violet", sort_order: 3 }),
  account({ id: "home", name: "居住", type: "expense", color: "amber", sort_order: 4 }),
];

describe("回顧卡出現的日子", () => {
  it("1～7 號回傳上個月，跨年也對", () => {
    expect(reviewMonthFor("2027-01-01")).toBe("2026-12");
    expect(reviewMonthFor("2026-12-07")).toBe("2026-11");
    expect(reviewMonthFor("2026-03-05")).toBe("2026-02");
  });

  it("8 號以後不出現", () => {
    expect(reviewMonthFor("2026-12-08")).toBeNull();
    expect(reviewMonthFor("2026-12-31")).toBeNull();
  });
});

describe("整理一個月的回顧", () => {
  // 11 月：飲食 8,320（含子類別午餐 1,000）、購物 5,400、娛樂 630、居住 12,000
  // 10 月：飲食 7,000、購物 8,000、娛樂 1,500、居住 12,000
  const statement = buildIncomeStatement(
    [row("food", 7320), row("lunch", 1000, "food"), row("shop", 5400), row("fun", 630), row("home", 12000)],
    [row("food", 7000), row("shop", 8000), row("fun", 1500), row("home", 12000)],
    accounts,
  );
  const entries: Entry[] = [
    entry({ id: "rent", amount: 12000, category_id: "home", entry_date: "2026-11-01", memo: "房租" }),
    entry({ id: "phones", amount: 3290, category_id: "shop", entry_date: "2026-11-14", memo: "  藍牙耳機 " }),
    entry({ id: "party", amount: 1860, category_id: "food", entry_date: "2026-11-22", memo: "生日聚餐" }),
    entry({ id: "lunch-a", amount: 1490, category_id: "lunch", entry_date: "2026-11-20" }),
    entry({ id: "lunch-b", amount: 1490, category_id: "lunch", entry_date: "2026-11-03", memo: "   " }),
    entry({ id: "salary", amount: 50000, kind: "income", category_id: null, to_account_id: "bank" }),
    entry({ id: "save", amount: 20000, kind: "transfer", category_id: null, to_account_id: "bank" }),
  ];
  const review = buildMonthReview({ month: "2026-11", statement, entries, recurringIds: new Set(["rent"]), accounts });

  it("總額與差額跟損益表一致", () => {
    expect(review.total).toBe(26350);
    expect(review.previous).toBe(28500);
    expect(review.diff).toBe(-2150);
    expect(review.signDay).toBe("11/30");
  });

  it("最大三筆排除固定支出與非支出，同金額取日期早的", () => {
    expect(review.top.map((p) => p.id)).toEqual(["phones", "party", "lunch-b"]);
  });

  it("備註去掉前後空白，沒有備註就用類別名稱，子類別沒有顏色就用父類別的", () => {
    const lunch = review.top[2];
    expect(lunch.label).toBe("午餐");
    expect(lunch.color).toBe("orange");
    expect(review.top[0]).toMatchObject({ label: "藍牙耳機", color: "pink", amount: 3290, date: "2026-11-14" });
  });

  it("變化最大的兩個父類別，子類別併入，差額為 0 的不列", () => {
    expect(review.changes).toEqual([
      { name: "購物", amount: -2600 },
      { name: "飲食", amount: 1320 },
    ]);
  });

  it("沒有固定支出時房租也算進最大三筆", () => {
    const all = buildMonthReview({ month: "2026-11", statement, entries, recurringIds: new Set(), accounts });
    expect(all.top.map((p) => p.id)).toEqual(["rent", "phones", "party"]);
  });

  it("上個月沒有支出就不比較", () => {
    const first = buildMonthReview({
      month: "2026-10",
      statement: buildIncomeStatement([row("food", 800)], [], accounts),
      entries: [entry({ id: "a", amount: 800, category_id: "food", entry_date: "2026-10-25" })],
      recurringIds: new Set(),
      accounts,
    });
    expect(first).toMatchObject({ total: 800, previous: null, diff: null, changes: [], signDay: "10/31" });
  });

  it("子類別是預設灰色或沒有顏色就用上層的顏色，自己選了別的顏色就用自己的", () => {
    const withKids = [
      ...accounts,
      account({ id: "snack", name: "點心", type: "expense", parent_id: "food", color: "slate" }),
      account({ id: "coffee", name: "咖啡", type: "expense", parent_id: "food", color: "sky" }),
      account({ id: "other", name: "其他支出", type: "expense", color: "slate" }),
    ];
    const colored = buildMonthReview({
      month: "2026-11",
      statement: buildIncomeStatement([row("snack", 300, "food"), row("coffee", 200, "food"), row("other", 100)], [], withKids),
      entries: [
        entry({ id: "s", amount: 300, category_id: "snack" }),
        entry({ id: "c", amount: 200, category_id: "coffee" }),
        entry({ id: "o", amount: 100, category_id: "other" }),
      ],
      recurringIds: new Set(),
      accounts: withKids,
    });
    expect(colored.top.map((p) => [p.id, p.color])).toEqual([
      ["s", "orange"],
      ["c", "sky"],
      ["o", "slate"],
    ]);
  });

  it("這個月沒有支出就不寫類別變化，免得和「沒有記到支出」矛盾", () => {
    const empty = buildMonthReview({
      month: "2026-12",
      statement: buildIncomeStatement([], [row("shop", 1627), row("food", 862)], accounts),
      entries: [],
      recurringIds: new Set(),
      accounts,
    });
    expect(empty).toMatchObject({ total: 0, previous: 2489, top: [], changes: [] });
    expect(headlineOf(empty)).toMatchObject({ verb: "沒有記到支出", tone: "empty" });
  });

  it("不在該月的交易不算", () => {
    const outside = buildMonthReview({
      month: "2026-11",
      statement,
      entries: [entry({ id: "dec", amount: 9999, entry_date: "2026-12-01" })],
      recurringIds: new Set(),
      accounts,
    });
    expect(outside.top).toEqual([]);
  });
});

describe("明信片的句子", () => {
  it("多花、少花、一樣", () => {
    expect(headlineOf({ total: 23480, diff: -2150 })).toEqual({ lead: "這個月比上個月", verb: "少花了", amount: "$2,150", tone: "less" });
    expect(headlineOf({ total: 23480, diff: 980 })).toEqual({ lead: "這個月比上個月", verb: "多花了", amount: "$980", tone: "more" });
    expect(headlineOf({ total: 23480, diff: 0 })).toEqual({ lead: "這個月跟上個月", verb: "花得一樣多", amount: null, tone: "same" });
  });

  it("不比較與沒有支出", () => {
    expect(headlineOf({ total: 800, diff: null })).toEqual({ lead: "這個月", verb: "花了", amount: "$800", tone: "plain" });
    expect(headlineOf({ total: 0, diff: null })).toEqual({ lead: "這個月", verb: "沒有記到支出", amount: null, tone: "empty" });
  });

  it("類別變化寫成一句話", () => {
    expect(changeSentence([{ name: "飲食", amount: 1320 }, { name: "購物", amount: -2600 }])).toBe("飲食多了 $1,320，購物少了 $2,600");
    expect(changeSentence([{ name: "娛樂", amount: -870 }])).toBe("娛樂少了 $870");
    expect(changeSentence([])).toBeNull();
  });
});
