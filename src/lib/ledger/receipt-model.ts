/**
 * 收據照片（里程碑 11 PR C）的純函式：路徑、保存期限。
 *
 * 照片放在 Supabase Storage 的私人 bucket `receipts`，路徑是 `<ledger_id>/<entry_id>/<隨機 uuid>.jpg`，
 * 資料庫的檢查（entry_tax_receipt_path_check、receipt_object_ok）跟這裡的格式一致。
 * Y 年的收據在 Y+1 年 5 月申報，國稅局 5 年內可以補查，所以留到 Y+6 年 5 月 31 日，6 月 1 日起刪除。
 */

export const RECEIPT_BUCKET = "receipts";

/** 壓縮設定：長邊 1600 px、JPEG 品質 0.7 起跳，目標一張 300 KB 以內；bucket 的上限是 1 MB */
export const RECEIPT_IMAGE = {
  maxLongEdge: 1600,
  qualities: [0.7, 0.55, 0.4],
  targetBytes: 300_000,
  maxBytes: 1_000_000,
} as const;

/** 留幾年（申報那一年之後） */
export const RECEIPT_KEEP_YEARS = 5;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PATH_RE = new RegExp(`^(${UUID})/(${UUID})/${UUID}\\.jpg$`);

export function receiptPath(ledgerId: string, entryId: string, random: string): string {
  return `${ledgerId}/${entryId}/${random}.jpg`;
}

/** 路徑格式對、而且是這本帳本這筆交易的 */
export function isReceiptPathOf(path: string, ledgerId: string, entryId: string): boolean {
  const m = PATH_RE.exec(path);
  return Boolean(m && m[1] === ledgerId && m[2] === entryId);
}

/** 照片會留到哪一天（含），YYYY-MM-DD：Y 年的帳留到 Y+6 年 5 月 31 日 */
export function receiptKeepUntil(entryDate: string): string {
  const year = Number(entryDate.slice(0, 4));
  return `${year + 1 + RECEIPT_KEEP_YEARS}-05-31`;
}

/** 這筆的照片是不是已經過了保存期限（today 用台北日期 YYYY-MM-DD） */
export function isReceiptExpired(entryDate: string, today: string): boolean {
  return today > receiptKeepUntil(entryDate);
}

/** 「照片會留到 2033 年 5 月 31 日」 */
export function receiptKeepLabel(entryDate: string): string {
  const [y, m, d] = receiptKeepUntil(entryDate).split("-").map(Number);
  return `照片會留到 ${y} 年 ${m} 月 ${d} 日，之後自動刪除`;
}

/** 表單上對照片做的事：換一張（已經壓縮好的 JPEG，previewUrl 是給畫面預覽的 object URL）、拿掉；沒動就是 undefined */
export type ReceiptChange = { action: "set"; blob: Blob; previewUrl?: string } | { action: "remove" };

/**
 * 存檔後這筆的照片路徑：沒動就沿用原本的；拿掉是 null；換一張用新上傳的路徑。
 * 不算進報稅時不放新照片（原本的照片要使用者自己拿掉）。
 */
export function nextReceiptPath(input: {
  existing: string | null;
  change: ReceiptChange | undefined;
  uploaded: string | null;
}): string | null {
  if (!input.change) return input.existing;
  if (input.change.action === "remove") return null;
  return input.uploaded ?? input.existing;
}
