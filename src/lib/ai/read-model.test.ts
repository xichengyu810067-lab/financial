import { describe, expect, it } from "vitest";
import { fakeReadOutput } from "./read-fake";
import { cleanAmount, cleanInvoiceNo, mergeCandidates, ReadOutputSchema, resolveDate, toCandidates, toInboxPayload, type Candidate, type ReadOutput } from "./read-model";

const tx = (over: Partial<ReadOutput["transactions"][number]> = {}): ReadOutput["transactions"][number] => ({
  year: null,
  month: 12,
  day: 3,
  amount: 85,
  direction: "expense",
  merchant: "全家",
  invoice_no: null,
  lines: [],
  ...over,
});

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

describe("resolveDate", () => {
  it("有年份就照用", () => {
    expect(resolveDate(2026, 11, 30, "2026-12-07")).toBe("2026-11-30");
  });
  it("沒有年份：取不晚於今天的最近那一年", () => {
    expect(resolveDate(null, 12, 3, "2026-12-07")).toBe("2026-12-03");
    expect(resolveDate(null, 12, 7, "2026-12-07")).toBe("2026-12-07");
    expect(resolveDate(null, 12, 8, "2026-12-07")).toBe("2025-12-08");
    expect(resolveDate(null, 12, 28, "2027-01-02")).toBe("2026-12-28");
  });
  it("不存在的日期或不合理的年份回 null", () => {
    expect(resolveDate(2026, 2, 30, "2026-12-07")).toBeNull();
    expect(resolveDate(2026, 13, 1, "2026-12-07")).toBeNull();
    expect(resolveDate(115, 12, 1, "2026-12-07")).toBeNull(); // 民國年沒換算
    expect(resolveDate(2030, 1, 1, "2026-12-07")).toBeNull();
    expect(resolveDate(null, 2, 29, "2026-12-07")).toBeNull(); // 2026 不是閏年
  });
  it("閏年 2/29", () => {
    expect(resolveDate(2028, 2, 29, "2028-03-01")).toBe("2028-02-29");
  });
});

describe("cleanAmount／cleanInvoiceNo", () => {
  it("金額取正、兩位小數、0 與超過上限回 null", () => {
    expect(cleanAmount(85)).toBe(85);
    expect(cleanAmount(-300)).toBe(300);
    expect(cleanAmount(12.345)).toBe(12.35);
    expect(cleanAmount(0)).toBeNull();
    expect(cleanAmount(0.001)).toBeNull();
    expect(cleanAmount(Number.NaN)).toBeNull();
    expect(cleanAmount(1e13)).toBeNull();
  });
  it("發票號碼去掉連字號與空白、轉大寫，格式不對回 null", () => {
    expect(cleanInvoiceNo("AB-12345678")).toBe("AB12345678");
    expect(cleanInvoiceNo("ab 1234 5678")).toBe("AB12345678");
    expect(cleanInvoiceNo("1234")).toBeNull();
    expect(cleanInvoiceNo("****1234")).toBeNull();
    expect(cleanInvoiceNo(null)).toBeNull();
  });
});

describe("toCandidates", () => {
  it("日期或金額讀不出來的丟掉並計數，其他欄位整理好", () => {
    const { candidates, dropped } = toCandidates(
      {
        kind: "invoice_list",
        unreadable_reason: null,
        transactions: [
          tx({ invoice_no: "ab-12345678", merchant: "  全家   台北店 ", lines: [{ name: " 拿鐵 ", qty: null, price: 55 }, { name: "  ", qty: 1, price: 1 }] }),
          tx({ month: 2, day: 30 }),
          tx({ amount: 0 }),
        ],
      },
      2,
      "2026-12-07",
    );
    expect(dropped).toBe(2);
    expect(candidates).toEqual([
      { image: 2, date: "2026-12-03", amount: 85, direction: "expense", merchantName: "全家 台北店", invoiceNo: "AB12345678", lines: [{ name: "拿鐵", qty: 1, price: 55 }] },
    ]);
  });
  it("店名太長截斷、品項最多 100 項", () => {
    const { candidates } = toCandidates(
      { kind: "receipt", unreadable_reason: null, transactions: [tx({ merchant: "店".repeat(300), lines: Array.from({ length: 150 }, (_, i) => ({ name: `品項${i}`, qty: 1, price: 1 })) })] },
      0,
      "2026-12-07",
    );
    expect(candidates[0].merchantName).toHaveLength(200);
    expect(candidates[0].lines).toHaveLength(100);
  });
});

describe("mergeCandidates", () => {
  it("兩張重疊的長清單：重疊的那幾筆只留一次", () => {
    const first = [cand({ date: "2026-12-01", amount: 10 }), cand({ date: "2026-12-02", amount: 20 }), cand({ date: "2026-12-03", amount: 30 })];
    const second = [cand({ image: 1, date: "2026-12-03", amount: 30 }), cand({ image: 1, date: "2026-12-04", amount: 40 })];
    expect(mergeCandidates([first, second]).map((c) => c.amount)).toEqual([10, 20, 30, 40]);
  });
  it("同一張截圖裡同一天同金額同店的兩筆是真的兩筆", () => {
    const list = [cand(), cand()];
    expect(mergeCandidates([list])).toHaveLength(2);
  });
  it("前一張有一筆、這張有兩筆一樣的：只多算一筆", () => {
    expect(mergeCandidates([[cand()], [cand({ image: 1 }), cand({ image: 1 })]])).toHaveLength(2);
  });
  it("有發票號碼看號碼，店名或金額讀得不一樣也算同一張", () => {
    const merged = mergeCandidates([[cand({ invoiceNo: "AB12345678", amount: 85 })], [cand({ image: 1, invoiceNo: "AB12345678", amount: 58, merchantName: "全家便利商店" })]]);
    expect(merged).toHaveLength(1);
    expect(merged[0].amount).toBe(85);
  });
  it("店名大小寫、空白不同也算同一家；方向不同不合併", () => {
    expect(mergeCandidates([[cand({ merchantName: "7-ELEVEN 台北" })], [cand({ image: 1, merchantName: "7-eleven台北" })]])).toHaveLength(1);
    expect(mergeCandidates([[cand()], [cand({ image: 1, direction: "refund" })]])).toHaveLength(2);
  });
});

describe("假結果與輸出格式", () => {
  it("假結果符合輸出格式；兩張合併後重疊的早餐店只剩一筆、號碼去掉連字號", () => {
    for (const i of [0, 1, 2]) expect(ReadOutputSchema.safeParse(fakeReadOutput(i)).success).toBe(true);
    const perImage = [0, 1].map((i) => toCandidates(fakeReadOutput(i), i, "2026-12-07").candidates);
    const merged = mergeCandidates(perImage);
    expect(merged.map((c) => `${c.date} ${c.amount} ${c.direction}`)).toEqual([
      "2026-12-01 85 expense",
      "2026-12-02 120 expense",
      "2026-12-03 45 expense",
      "2026-12-04 1280 expense",
      "2026-12-05 300 refund",
    ]);
    expect(merged[0].invoiceNo).toBe("ZZ90000001");
  });
  it("放進待確認匣的欄位名稱對得上 add_inbox_ai_items", () => {
    expect(toInboxPayload(cand({ invoiceNo: "AB12345678", lines: [{ name: "拿鐵", qty: 1, price: 85 }] }))).toEqual({
      entry_date: "2026-12-03",
      amount: 85,
      merchant_name: "全家",
      invoice_no: "AB12345678",
      items: [{ name: "拿鐵", qty: 1, price: 85 }],
    });
  });
});
