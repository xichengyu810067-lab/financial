import { describe, expect, it } from "vitest";
import { isReceiptExpired, isReceiptPathOf, nextReceiptPath, receiptKeepLabel, receiptKeepUntil, receiptPath } from "./receipt-model";

const L = "11111111-1111-4111-8111-111111111111";
const E = "22222222-2222-4222-8222-222222222222";
const R = "33333333-3333-4333-8333-333333333333";

describe("路徑", () => {
  it("<帳本>/<交易>/<隨機>.jpg", () => {
    expect(receiptPath(L, E, R)).toBe(`${L}/${E}/${R}.jpg`);
    expect(isReceiptPathOf(receiptPath(L, E, R), L, E)).toBe(true);
  });

  it("別的交易、別的帳本、不是 jpg、多一層都不算", () => {
    expect(isReceiptPathOf(receiptPath(L, E, R), L, R)).toBe(false);
    expect(isReceiptPathOf(receiptPath(L, E, R), E, E)).toBe(false);
    expect(isReceiptPathOf(`${L}/${E}/${R}.png`, L, E)).toBe(false);
    expect(isReceiptPathOf(`${L}/${E}/../${R}.jpg`, L, E)).toBe(false);
  });
});

describe("保存期限：Y 年的帳留到 Y+6 年 5 月 31 日", () => {
  it("2027 年的帳 2028 年 5 月申報，留到 2033 年 5 月 31 日", () => {
    expect(receiptKeepUntil("2027-01-01")).toBe("2033-05-31");
    expect(receiptKeepUntil("2027-12-31")).toBe("2033-05-31");
    expect(receiptKeepLabel("2027-03-15")).toBe("照片會留到 2033 年 5 月 31 日，之後自動刪除");
  });

  it("6 月 1 日起才算到期", () => {
    expect(isReceiptExpired("2027-12-31", "2033-05-31")).toBe(false);
    expect(isReceiptExpired("2027-01-01", "2033-06-01")).toBe(true);
    expect(isReceiptExpired("2026-12-14", "2026-12-14")).toBe(false);
  });
});

describe("存檔後的照片路徑", () => {
  it("沒動沿用、拿掉是 null、換一張用新的", () => {
    const blob = new Blob(["x"]);
    expect(nextReceiptPath({ existing: "old", change: undefined, uploaded: null })).toBe("old");
    expect(nextReceiptPath({ existing: "old", change: { action: "remove" }, uploaded: null })).toBeNull();
    expect(nextReceiptPath({ existing: "old", change: { action: "set", blob }, uploaded: "new" })).toBe("new");
    expect(nextReceiptPath({ existing: null, change: { action: "set", blob }, uploaded: null })).toBeNull();
  });
});
