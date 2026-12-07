import { describe, expect, it } from "vitest";
import { fitLongEdge } from "./image-prep";
import type { Candidate } from "./read-model";
import { blockedReason, chosenRows, duplicateMap, initialRows, monthStartIso, rowProblem, rowsToPayload, summarizeUsage } from "./review-model";

const cand = (over: Partial<Candidate> = {}): Candidate => ({
  image: 0,
  date: "2026-12-03",
  amount: 85,
  direction: "expense",
  merchantName: "全家",
  invoiceNo: null,
  lines: [],
  ...over,
});

describe("initialRows／blockedReason", () => {
  it("一般支出預設勾；可能重複不勾但可以勾；已在待確認匣、退款、收入不能勾", () => {
    const rows = initialRows(
      [cand(), cand({ amount: 45 }), cand({ invoiceNo: "AB12345678" }), cand({ direction: "refund" }), cand({ direction: "income" })],
      new Map([
        [1, "possible"],
        [2, "in_inbox"],
      ]),
    );
    expect(rows.map((r) => r.checked)).toEqual([true, false, false, false, false]);
    expect(rows.map((r) => blockedReason(r) !== null)).toEqual([false, false, true, true, true]);
    expect(blockedReason(rows[3])).toContain("退款");
  });
  it("沒有店名時欄位是空字串，金額轉成字串讓使用者改", () => {
    const [row] = initialRows([cand({ merchantName: null, amount: 12.5 })], new Map());
    expect(row.merchant).toBe("");
    expect(row.amount).toBe("12.5");
  });
});

describe("duplicateMap", () => {
  it("同一筆兩種理由以已在待確認匣為準；不認得的理由略過", () => {
    const map = duplicateMap([
      { idx: 0, reason: "in_inbox" },
      { idx: 0, reason: "possible" },
      { idx: 1, reason: "possible" },
      { idx: 1, reason: "in_inbox" },
      { idx: 2, reason: "???" },
    ]);
    expect([...map.entries()]).toEqual([
      [0, "in_inbox"],
      [1, "in_inbox"],
    ]);
  });
});

describe("rowProblem", () => {
  const ok = { date: "2026-12-03", merchant: "全家", amount: "85" };
  it("正常的沒有問題", () => expect(rowProblem(ok)).toBeNull());
  it("日期、金額、店名檢查", () => {
    expect(rowProblem({ ...ok, date: "" })).toBe("日期不對");
    expect(rowProblem({ ...ok, date: "2026-02-30" })).toBe("日期不對");
    expect(rowProblem({ ...ok, amount: "" })).toBe("金額要大於 0");
    expect(rowProblem({ ...ok, amount: "0" })).toBe("金額要大於 0");
    expect(rowProblem({ ...ok, amount: "abc" })).toBe("金額要大於 0");
    expect(rowProblem({ ...ok, amount: "1.234" })).toBe("金額最多兩位小數");
    expect(rowProblem({ ...ok, merchant: "店".repeat(201) })).toBe("店名最多 200 字");
  });
});

describe("rowsToPayload", () => {
  it("只送勾選且能放的，用改過的日期、店名、金額；空店名送 null", () => {
    const rows = initialRows([cand({ invoiceNo: "AB12345678", lines: [{ name: "拿鐵", qty: 1, price: 85 }] }), cand({ amount: 45 }), cand({ direction: "refund" })], new Map());
    rows[0] = { ...rows[0], date: "2026-12-02", merchant: "  全家  台北店 ", amount: "86.5" };
    rows[1] = { ...rows[1], checked: false };
    rows[2] = { ...rows[2], checked: true }; // 退款就算被勾也不送
    expect(chosenRows(rows)).toHaveLength(1);
    expect(rowsToPayload(rows)).toEqual([
      { entry_date: "2026-12-02", amount: 86.5, merchant_name: "全家 台北店", invoice_no: "AB12345678", items: [{ name: "拿鐵", qty: 1, price: 85 }] },
    ]);
    rows[0] = { ...rows[0], merchant: "   " };
    expect(rowsToPayload(rows)[0].merchant_name).toBeNull();
  });
});

describe("用量", () => {
  it("依模型定價估算；測試用的 fake 不算錢；帶日期的模型名稱也認得", () => {
    const usage = summarizeUsage([
      { images: 1, input_tokens: 5000, output_tokens: 1500, model: "claude-opus-5-5" },
      { images: 3, input_tokens: 0, output_tokens: 0, model: "fake" },
      { images: 1, input_tokens: 1_000_000, output_tokens: 0, model: "claude-opus-5-5-20261101" },
    ]);
    expect(usage.images).toBe(5);
    expect(usage.usd).toBeCloseTo(0.02 + 0.03 + 4, 6);
  });
  it("本月一號用台灣時間", () => {
    expect(monthStartIso(new Date("2026-11-30T16:30:00Z"))).toBe("2026-12-01T00:00:00+08:00");
    expect(monthStartIso(new Date("2026-12-07T03:00:00Z"))).toBe("2026-12-01T00:00:00+08:00");
  });
});

describe("fitLongEdge", () => {
  it("長邊超過上限才等比例縮小", () => {
    expect(fitLongEdge(1179, 2556)).toEqual({ width: 1179, height: 2556 });
    expect(fitLongEdge(1290, 2796)).toEqual({ width: 1188, height: 2576 });
    expect(fitLongEdge(4032, 3024)).toEqual({ width: 2576, height: 1932 });
    expect(fitLongEdge(100, 50, 10)).toEqual({ width: 10, height: 5 });
  });
});
