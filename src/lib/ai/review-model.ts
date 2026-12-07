import { toInboxPayload, type Candidate } from "./read-model";

/**
 * 讀截圖的勾選頁（里程碑 9 PR B）：候選項目 → 一列一筆，可以改日期、店名、金額，勾了才放進待確認匣。
 * 純函式，方便單元測試；畫面在 src/app/(app)/inbox/read。
 */

/** find_possible_duplicates 的結果：in_inbox 已在待確認匣或帳本（發票號碼相同）；possible 同一天同金額 */
export type DuplicateReason = "in_inbox" | "possible";

export interface ReviewRow {
  key: string;
  candidate: Candidate;
  duplicate: DuplicateReason | null;
  checked: boolean;
  date: string;
  merchant: string;
  amount: string;
}

/** 這一列能不能勾：第一版只收支出；已在待確認匣的不能再放 */
export function blockedReason(row: Pick<ReviewRow, "candidate" | "duplicate">): string | null {
  if (row.candidate.direction === "refund") return "退款，第一版只收支出";
  if (row.candidate.direction === "income") return "收入，第一版只收支出";
  if (row.duplicate === "in_inbox") return "已在待確認匣或帳本";
  return null;
}

/** 讀完的候選項目 → 勾選頁的列；可能重複的預設不勾 */
export function initialRows(candidates: Candidate[], duplicates: Map<number, DuplicateReason>): ReviewRow[] {
  return candidates.map((candidate, i) => {
    const duplicate = duplicates.get(i) ?? null;
    return {
      key: `${candidate.image}-${i}`,
      candidate,
      duplicate,
      checked: blockedReason({ candidate, duplicate }) === null && duplicate === null,
      date: candidate.date,
      merchant: candidate.merchantName ?? "",
      amount: String(candidate.amount),
    };
  });
}

/** find_possible_duplicates 回傳的列 → 以候選項目位置查的對照表（同一筆兩種理由時以 in_inbox 為準） */
export function duplicateMap(rows: { idx: number; reason: string }[]): Map<number, DuplicateReason> {
  const map = new Map<number, DuplicateReason>();
  for (const { idx, reason } of rows) {
    if (reason !== "in_inbox" && reason !== "possible") continue;
    if (map.get(idx) === "in_inbox") continue;
    map.set(idx, reason);
  }
  return map;
}

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 檢查改過的欄位；沒問題回 null，否則回一句原因 */
export function rowProblem(row: Pick<ReviewRow, "date" | "merchant" | "amount">): string | null {
  if (!validDate(row.date)) return "日期不對";
  const amount = Number(row.amount);
  if (row.amount.trim() === "" || !Number.isFinite(amount) || amount <= 0) return "金額要大於 0";
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) return "金額最多兩位小數";
  if (amount >= 1e12) return "金額太大";
  if (row.merchant.trim().length > 200) return "店名最多 200 字";
  return null;
}

/** 勾選且能放的列 */
export function chosenRows(rows: ReviewRow[]): ReviewRow[] {
  return rows.filter((r) => r.checked && blockedReason(r) === null);
}

/** 勾選的列 → add_inbox_ai_items 的 p_items（用改過的日期、店名、金額） */
export function rowsToPayload(rows: ReviewRow[]) {
  return chosenRows(rows).map((r) =>
    toInboxPayload({
      date: r.date,
      amount: Math.round(Number(r.amount) * 100) / 100,
      merchantName: r.merchant.trim().replace(/\s+/g, " ") || null,
      invoiceNo: r.candidate.invoiceNo,
      lines: r.candidate.lines,
    }),
  );
}

// ---------------------------------------------------------------------------
// 設定頁的用量卡：本月讀了幾張、約花多少
// ---------------------------------------------------------------------------

/** Claude Opus 5.5 定價（美元／百萬 token，2026-12 官方定價頁）；換模型時一起改 */
export const PRICE_PER_MTOK: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
};

export interface UsageRow {
  images: number;
  input_tokens: number;
  output_tokens: number;
  model: string;
}

/** 本月張數與約略花費（美元）；不認得的模型（例如測試用的 fake）不算錢 */
export function summarizeUsage(rows: UsageRow[]): { images: number; usd: number } {
  let images = 0;
  let usd = 0;
  for (const r of rows) {
    images += r.images;
    const price = PRICE_PER_MTOK[r.model] ?? PRICE_PER_MTOK[r.model.replace(/-\d{8}$/, "")];
    if (price) usd += (r.input_tokens * price.input + r.output_tokens * price.output) / 1e6;
  }
  return { images, usd };
}

/** 台灣時間本月一號 00:00 的 ISO 字串（查 ai_reads 用） */
export function monthStartIso(now = new Date()): string {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(now);
  return `${ymd.slice(0, 7)}-01T00:00:00+08:00`;
}
