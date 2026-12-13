import { describe, expect, it } from "vitest";
import type { EntryTax, TaxPerson } from "./tax-model";
import {
  buildTaxReport,
  defaultTaxYear,
  partialStartMonth,
  standardDeduction,
  taxReportCsv,
  taxYearLabel,
  taxYearOptions,
  verdictOf,
  type TaxEntryInput,
} from "./tax-report-model";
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
  created_at: "2027-01-01T00:00:00Z",
  ...overrides,
});

const accountsById = new Map(
  [
    account({ id: "medical", name: "醫療", type: "expense", tax_kind: "medical" }),
    account({ id: "clinic", name: "看診", type: "expense", parent_id: "medical" }),
    account({ id: "insurance", name: "保險", type: "expense", tax_kind: "insurance" }),
    account({ id: "food", name: "飲食", type: "expense" }),
    account({ id: "charity", name: "捐贈", type: "expense", tax_kind: "donation" }),
    account({ id: "salary", name: "薪資", type: "revenue" }),
  ].map((a) => [a.id, a]),
);

let seq = 0;
const entry = (category_id: string, amount: number, entry_date = "2027-03-02", memo: string | null = null, kind = "expense"): TaxEntryInput => ({
  id: `e${String(++seq).padStart(3, "0")}`,
  kind,
  entry_date,
  amount,
  category_id,
  memo,
});

const dad: TaxPerson = { id: "dad", name: "爸爸", relation: "family", sort_order: 2 };
const wife: TaxPerson = { id: "wife", name: "小美", relation: "spouse", sort_order: 1 };
const tax = (entry_id: string, kind: EntryTax["kind"], person_id: string | null = null): [string, EntryTax] => [entry_id, { entry_id, kind, person_id }];

describe("年份", () => {
  it("1～5 月看去年、6～12 月看今年，不早於帳本開始那年", () => {
    expect(defaultTaxYear("2028-05-31", "2026-11-01")).toBe(2027);
    expect(defaultTaxYear("2028-06-01", "2026-11-01")).toBe(2028);
    expect(defaultTaxYear("2027-03-01", "2027-02-01")).toBe(2027);
    expect(taxYearOptions("2028-02-01", "2026-11-01")).toEqual([2026, 2027, 2028]);
  });

  it("寫法：2027 年的帳（116 年度，2028 年 5 月申報）", () => {
    expect(taxYearLabel(2027)).toEqual({ title: "2027 年的帳", detail: "116 年度，2028 年 5 月申報" });
  });

  it("帳本年中才開始的那一年標成不完整", () => {
    expect(partialStartMonth(2026, "2026-11-01")).toBe(11);
    expect(partialStartMonth(2027, "2026-11-01")).toBeNull();
    expect(partialStartMonth(2027, "2027-01-01")).toBeNull();
  });
});

describe("標準扣除額", () => {
  it("115 年度單身 13.6 萬、有配偶 27.2 萬", () => {
    expect(standardDeduction(2026, false)).toEqual({ amount: 136_000, married: false, rocYear: 115, announced: true });
    expect(standardDeduction(2026, true).amount).toBe(272_000);
  });

  it("還沒公告的年度先用最近一年，標成未公告", () => {
    expect(standardDeduction(2027, false)).toEqual({ amount: 136_000, married: false, rocYear: 115, announced: false });
  });
});

describe("划不划算", () => {
  it("標準扣除比較多時寫出差多少", () => {
    expect(verdictOf(100_000, 136_000)).toEqual({
      better: "standard",
      diff: 36_000,
      sentence: "用標準扣除比較多，多 $36,000",
      shortfall: "列舉還差 $36,000 才划算",
    });
  });

  it("列舉比較多", () => {
    expect(verdictOf(150_000, 136_000)).toMatchObject({ better: "itemized", diff: 14_000, sentence: "列舉比較多，多 $14,000", shortfall: null });
  });

  it("一樣多就用標準扣除", () => {
    expect(verdictOf(136_000, 136_000)).toMatchObject({ better: "standard", sentence: "兩個一樣多，用標準扣除就好", shortfall: null });
  });
});

describe("buildTaxReport", () => {
  it("只算這一年的支出，跟類別、單筆改項目、改成不算、子類別跟上層", () => {
    const visit = entry("clinic", 450, "2027-03-02", "感冒");
    const vitamins = entry("medical", 800, "2027-03-05", "保健食品");
    const gift = entry("food", 1000, "2027-04-01", "義賣");
    const lastYear = entry("medical", 300, "2026-12-30");
    const income = entry("salary", 50_000, "2027-01-05", null, "income");
    const report = buildTaxReport({
      year: 2027,
      entries: [visit, vitamins, gift, lastYear, income],
      overrides: new Map([tax(vitamins.id, "none"), tax(gift.id, "donation")]),
      accountsById,
      people: [],
    });
    expect(report.groups.map((g) => [g.label, g.total])).toEqual([
      ["醫藥及生育費", 450],
      ["捐贈", 1000],
    ]);
    expect(report.groups[0].people[0]).toMatchObject({ name: "本人", lines: [{ categoryName: "醫療 › 看診" }] });
    expect(report.lineCount).toBe(2);
    expect(report.revenue).toBe(50_000);
    expect(report.itemized).toBe(1450);
    expect(report.standard.amount).toBe(136_000);
  });

  it("保險按人算，超過 2.4 萬只算 2.4 萬並標出來；人的順序是本人、配偶、家人", () => {
    const mine = entry("insurance", 20_000);
    const dad1 = entry("insurance", 18_000, "2027-02-01");
    const dad2 = entry("insurance", 13_000, "2027-08-01");
    const hers = entry("insurance", 5_000);
    const report = buildTaxReport({
      year: 2027,
      entries: [dad1, mine, hers, dad2],
      overrides: new Map([tax(dad1.id, null, "dad"), tax(dad2.id, null, "dad"), tax(hers.id, null, "wife")]),
      accountsById,
      people: [wife, dad],
    });
    const group = report.groups[0];
    expect(group.people.map((p) => [p.name, p.relationLabel, p.total, p.deductible, p.overCap])).toEqual([
      ["本人", "本人", 20_000, 20_000, false],
      ["小美", "配偶", 5_000, 5_000, false],
      ["爸爸", "家人", 31_000, 24_000, true],
    ]);
    expect(group.total).toBe(56_000);
    expect(group.deductible).toBe(49_000);
    expect(group.capNotes).toEqual(["爸爸的保險費 $31,000，只能算 $24,000"]);
    // 有配偶：標準扣除額用夫妻的金額
    expect(report.standard).toMatchObject({ amount: 272_000, married: true });
    expect(report.verdict).toMatchObject({ better: "standard", diff: 223_000 });
  });

  it("捐贈最多算到收入的 20%（估計）；沒記收入時算 0", () => {
    const gift = entry("charity", 30_000);
    const income = entry("salary", 100_000, "2027-01-05", null, "income");
    const capped = buildTaxReport({ year: 2027, entries: [gift, income], overrides: new Map(), accountsById, people: [] });
    expect(capped.groups[0]).toMatchObject({ total: 30_000, deductible: 20_000 });
    expect(capped.groups[0].capNotes[0]).toBe("捐贈 $30,000，估計只能算 $20,000（收入 $100,000 的 20%）");

    const noIncome = buildTaxReport({ year: 2027, entries: [gift], overrides: new Map(), accountsById, people: [] });
    expect(noIncome.groups[0].deductible).toBe(0);
    expect(noIncome.groups[0].capNotes[0]).toContain("沒有記收入");
  });

  it("購屋借款利息最多 30 萬；超過標準扣除時列舉比較多", () => {
    const interest = entry("food", 320_000);
    const report = buildTaxReport({
      year: 2027,
      entries: [interest],
      overrides: new Map([tax(interest.id, "mortgage_interest")]),
      accountsById,
      people: [],
    });
    expect(report.groups[0]).toMatchObject({ total: 320_000, deductible: 300_000 });
    expect(report.itemized).toBe(300_000);
    expect(report.verdict).toMatchObject({ better: "itemized", sentence: "列舉比較多，多 $164,000" });
  });

  it("小數金額不會累積誤差", () => {
    const report = buildTaxReport({
      year: 2027,
      entries: [entry("medical", 0.1), entry("medical", 0.2)],
      overrides: new Map(),
      accountsById,
      people: [],
    });
    expect(report.groups[0].total).toBe(0.3);
  });
});

describe("taxReportCsv", () => {
  it("UTF-8 BOM、CRLF、逗號與引號加引號、開頭是 = 的備註不會變公式", () => {
    const a = entry("medical", 450, "2027-03-02", '掛號,"初診"');
    const b = entry("medical", 50, "2027-03-03", "=1+1");
    // a 只有收據照片（跟類別、本人）：還是算本人的醫藥費，CSV 標「有」
    const overrides = new Map([[a.id, { entry_id: a.id, kind: null, person_id: null, receipt_path: "L/E/r.jpg" }]]);
    const report = buildTaxReport({ year: 2027, entries: [a, b], overrides, accountsById, people: [] });
    expect(report.groups[0].people[0].lines.map((l) => l.hasReceipt)).toEqual([true, false]);
    const csv = taxReportCsv(report);
    expect(csv.startsWith("﻿報稅清單,2027 年的帳（116 年度，2028 年 5 月申報）\r\n")).toBe(true);
    expect(csv).toContain("項目,是誰的,日期,類別,備註,金額,收據照片\r\n");
    expect(csv).toContain('醫藥及生育費,本人,2027-03-02,醫療,"掛號,""初診""",450,有\r\n');
    expect(csv).toContain("醫藥及生育費,本人,2027-03-03,醫療,'=1+1,50,\r\n");
    expect(csv).toContain("列舉合計,500\r\n");
    expect(csv).toContain("標準扣除額,136000,單身，115 年度金額（116 年度還沒公告）\r\n");
    // 「$135,500」有逗號，整格加引號
    expect(csv).toContain('結果,"用標準扣除比較多，多 $135,500；列舉還差 $135,500 才划算"\r\n');
  });
});
