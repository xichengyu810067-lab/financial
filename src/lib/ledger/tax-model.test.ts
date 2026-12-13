import { describe, expect, it } from "vitest";
import {
  categoryTaxKind,
  effectiveTaxKind,
  entryTaxToSave,
  isTaxOverride,
  sortTaxPeople,
  TAX_KIND_LABELS,
  TAX_KINDS,
} from "./tax-model";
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

const accounts = [
  account({ id: "medical", name: "醫療", type: "expense", tax_kind: "medical" }),
  account({ id: "clinic", name: "看診", type: "expense", parent_id: "medical" }),
  account({ id: "dental", name: "牙醫", type: "expense", parent_id: "medical", tax_kind: "insurance" }),
  account({ id: "food", name: "飲食", type: "expense" }),
  account({ id: "salary", name: "薪資", type: "revenue", tax_kind: "medical" }),
  account({ id: "odd", name: "奇怪的值", type: "expense", tax_kind: "rent" }),
];
const byId = new Map(accounts.map((a) => [a.id, a]));
const expense = (category_id: string | null) => ({ kind: "expense", category_id });

describe("類別的報稅項目", () => {
  it("自己有設用自己的，子類別沒設跟上層", () => {
    expect(categoryTaxKind("medical", byId)).toBe("medical");
    expect(categoryTaxKind("clinic", byId)).toBe("medical");
    expect(categoryTaxKind("dental", byId)).toBe("insurance");
    expect(categoryTaxKind("food", byId)).toBeNull();
  });

  it("收入類別、不認得的值、找不到的類別都不算", () => {
    expect(categoryTaxKind("salary", byId)).toBeNull();
    expect(categoryTaxKind("odd", byId)).toBeNull();
    expect(categoryTaxKind("missing", byId)).toBeNull();
    expect(categoryTaxKind(null, byId)).toBeNull();
  });
});

describe("這筆算哪一項", () => {
  it("沒改過就跟類別", () => {
    expect(effectiveTaxKind(expense("clinic"), undefined, byId)).toBe("medical");
    expect(effectiveTaxKind(expense("food"), undefined, byId)).toBeNull();
  });

  it("單筆改成某一項或不算", () => {
    expect(effectiveTaxKind(expense("food"), { kind: "donation" }, byId)).toBe("donation");
    expect(effectiveTaxKind(expense("clinic"), { kind: "none" }, byId)).toBeNull();
    // 只改了是誰的（kind 為空）：還是跟類別
    expect(effectiveTaxKind(expense("clinic"), { kind: null }, byId)).toBe("medical");
  });

  it("只算支出：收入、轉帳就算有設定也不算", () => {
    expect(effectiveTaxKind({ kind: "income", category_id: "salary" }, { kind: "medical" }, byId)).toBeNull();
    expect(effectiveTaxKind({ kind: "transfer", category_id: null }, { kind: "donation" }, byId)).toBeNull();
  });
});

describe("要存的報稅設定", () => {
  it("跟類別又是本人就不存", () => {
    expect(entryTaxToSave("expense", { kind: null, personId: null })).toBeNull();
  });

  it("改了項目或是誰的就存", () => {
    expect(entryTaxToSave("expense", { kind: "none", personId: null })).toEqual({ kind: "none", person_id: null, receipt_path: null });
    expect(entryTaxToSave("expense", { kind: null, personId: "p1" })).toEqual({ kind: null, person_id: "p1", receipt_path: null });
  });

  it("跟類別又是本人，但有收據照片，也要存一列", () => {
    expect(entryTaxToSave("expense", { kind: null, personId: null }, "L/E/x.jpg")).toEqual({ kind: null, person_id: null, receipt_path: "L/E/x.jpg" });
  });

  it("不是支出一律不存（照片也一起拿掉）", () => {
    expect(entryTaxToSave("income", { kind: "medical", personId: "p1" })).toBeNull();
    expect(entryTaxToSave("transfer", { kind: null, personId: null }, "L/E/x.jpg")).toBeNull();
  });
});

describe("其他", () => {
  it("六種項目都有名稱；none 也是合法的單筆選擇", () => {
    expect(TAX_KINDS.map((k) => TAX_KIND_LABELS[k])).toEqual(["醫藥及生育費", "人身保險費", "健保費", "捐贈", "購屋借款利息", "災害損失"]);
    expect(isTaxOverride("none")).toBe(true);
    expect(isTaxOverride("rent")).toBe(false);
  });

  it("報稅對象：配偶在前，其餘照順序", () => {
    const people = [
      { id: "b", name: "爸爸", relation: "family" as const, sort_order: 2 },
      { id: "m", name: "媽媽", relation: "family" as const, sort_order: 1 },
      { id: "s", name: "小美", relation: "spouse" as const, sort_order: 9 },
    ];
    expect(sortTaxPeople(people).map((p) => p.id)).toEqual(["s", "m", "b"]);
  });
});
