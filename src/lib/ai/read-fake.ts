import type { ReadOutput } from "./read-model";

/**
 * 假結果模式（AI_READ_FAKE=1，正式站不會生效）：CI 與 E2E 用，不呼叫 Anthropic、不花錢。
 * 第 1 張是發票列表（三筆，其中一筆跟第 2 張重疊），第 2 張是刷卡紀錄（含一筆退款），之後都是讀不出來的圖。
 * 店名都以 [E2E] 開頭、發票用 ZZ 字軌：E2E 的 setup／teardown 依此清理。
 */
export function fakeReadOutput(image: number): ReadOutput {
  if (image === 0) {
    return {
      kind: "invoice_list",
      unreadable_reason: null,
      transactions: [
        { year: null, month: 12, day: 1, amount: 85, direction: "expense", merchant: "[E2E]全家便利商店", invoice_no: "ZZ-90000001", lines: [{ name: "拿鐵", qty: 1, price: 85 }] },
        { year: null, month: 12, day: 2, amount: 120, direction: "expense", merchant: "[E2E]測試便當店", invoice_no: "ZZ90000002", lines: [] },
        { year: null, month: 12, day: 3, amount: 45, direction: "expense", merchant: "[E2E]測試早餐店", invoice_no: null, lines: [] },
      ],
    };
  }
  if (image === 1) {
    return {
      kind: "card_app",
      unreadable_reason: null,
      transactions: [
        { year: null, month: 12, day: 3, amount: 45, direction: "expense", merchant: "[E2E]測試早餐店", invoice_no: null, lines: [] },
        { year: null, month: 12, day: 4, amount: 1280, direction: "expense", merchant: "[E2E]測試百貨", invoice_no: null, lines: [] },
        { year: null, month: 12, day: 5, amount: 300, direction: "refund", merchant: "[E2E]測試百貨", invoice_no: null, lines: [] },
      ],
    };
  }
  return { kind: "other", transactions: [], unreadable_reason: "測試用：這張讀不出交易" };
}

export function fakeModeEnabled(): boolean {
  return process.env.AI_READ_FAKE === "1" && process.env.VERCEL_ENV !== "production";
}
