import type { Account } from "./types";

/**
 * 報稅整理（里程碑 11）的純函式。docs/milestone-11.md
 * - 支出類別可以設報稅項目（accounts.tax_kind），子類別沒設就跟著上層。
 * - 單筆可以改（entry_tax.kind：改成某一項，或 none＝不算），也可以改成別人的（entry_tax.person_id；空的＝本人）。
 * - 跟類別、本人時不存列，所以 entry_tax 只有「改過」的那幾筆。
 */

export const TAX_KINDS = ["medical", "insurance", "nhi", "donation", "mortgage_interest", "disaster"] as const;
export type TaxKind = (typeof TAX_KINDS)[number];

/** 單筆的報稅項目：某一項，或 none＝不算（null＝跟類別） */
export type TaxOverride = TaxKind | "none";

export const TAX_KIND_LABELS: Record<TaxKind, string> = {
  medical: "醫藥及生育費",
  insurance: "人身保險費",
  nhi: "健保費",
  donation: "捐贈",
  mortgage_interest: "購屋借款利息",
  disaster: "災害損失",
};

export const SELF_LABEL = "本人";

export type TaxRelation = "spouse" | "family";
export const TAX_RELATION_LABELS: Record<TaxRelation, string> = { spouse: "配偶", family: "家人" };

/** 報稅對象（本人不存列） */
export interface TaxPerson {
  id: string;
  name: string;
  relation: TaxRelation;
  sort_order: number;
}

/** 一筆交易改過的報稅設定（entry_tax 的一列） */
export interface EntryTax {
  entry_id: string;
  kind: TaxOverride | null;
  person_id: string | null;
  /** 收據照片在 Storage 的路徑（PR C）；沒有照片是 null。舊的測試資料可以不給 */
  receipt_path?: string | null;
}

export function isTaxKind(value: unknown): value is TaxKind {
  return typeof value === "string" && (TAX_KINDS as readonly string[]).includes(value);
}

export function isTaxOverride(value: unknown): value is TaxOverride {
  return value === "none" || isTaxKind(value);
}

/** 類別的報稅項目：自己有設就用自己的，沒設跟上層 */
export function categoryTaxKind(categoryId: string | null | undefined, accountsById: Map<string, Account>): TaxKind | null {
  const category = categoryId ? accountsById.get(categoryId) : undefined;
  if (!category || category.type !== "expense") return null;
  if (isTaxKind(category.tax_kind)) return category.tax_kind;
  const parent = category.parent_id ? accountsById.get(category.parent_id) : undefined;
  return parent && parent.type === "expense" && isTaxKind(parent.tax_kind) ? parent.tax_kind : null;
}

/** 這筆最後算哪一項：只算支出；單筆改過就照單筆（不算＝null），沒改就跟類別 */
export function effectiveTaxKind(
  entry: { kind: string; category_id: string | null },
  override: Pick<EntryTax, "kind"> | undefined,
  accountsById: Map<string, Account>,
): TaxKind | null {
  if (entry.kind !== "expense") return null;
  if (override?.kind === "none") return null;
  if (isTaxKind(override?.kind)) return override.kind;
  return categoryTaxKind(entry.category_id, accountsById);
}

/**
 * 表單上的選擇轉成要存的列：跟類別、本人、又沒有收據照片就不存（回傳 null，有舊的就刪掉）。
 * 不是支出也一律不存（照片跟著那一列一起刪）。
 */
export function entryTaxToSave(
  entryKind: string,
  choice: { kind: TaxOverride | null; personId: string | null },
  receiptPath: string | null = null,
): { kind: TaxOverride | null; person_id: string | null; receipt_path: string | null } | null {
  if (entryKind !== "expense") return null;
  if (choice.kind === null && choice.personId === null && receiptPath === null) return null;
  return { kind: choice.kind, person_id: choice.personId, receipt_path: receiptPath };
}

/** 報稅對象排序：配偶在前，其餘照 sort_order、名字 */
export function sortTaxPeople<T extends Pick<TaxPerson, "relation" | "sort_order" | "name">>(people: readonly T[]): T[] {
  return [...people].sort(
    (a, b) =>
      (a.relation === "spouse" ? 0 : 1) - (b.relation === "spouse" ? 0 : 1) ||
      a.sort_order - b.sort_order ||
      a.name.localeCompare(b.name, "zh-Hant"),
  );
}
