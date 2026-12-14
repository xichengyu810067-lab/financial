/**
 * 所有查詢鍵集中在這裡。鍵的前綴就是失效（invalidate）的單位：
 *   ["entries", ledgerId]  交易列表
 *   ["reports", ledgerId]  報表、圖表、一天一頁的統計、目標進度（任何記帳都會影響）
 *   ["inbox", ledgerId]    待確認匣、固定支出、自動分類規則
 * 寫入後要刷新哪些前綴，統一由 ./invalidate 的對照表決定。
 */

export const keys = {
  profile: ["profile"] as const,
  ledger: ["ledger"] as const,
  /** 截圖 AI 讀取的用量（每個使用者自己的，不屬於帳本） */
  aiUsage: (since: string) => ["ai-usage", since] as const,
  accounts: (ledgerId: string) => ["accounts", ledgerId] as const,
  balances: (ledgerId: string) => ["balances", ledgerId] as const,
  openings: (ledgerId: string) => ["openings", ledgerId] as const,

  entries: {
    all: (ledgerId: string) => ["entries", ledgerId] as const,
    month: (ledgerId: string, month: string) => ["entries", ledgerId, "month", month] as const,
    range: (ledgerId: string, from: string, to: string) => ["entries", ledgerId, "range", from, to] as const,
    /** 單筆改過的報稅設定（里程碑 11）；放在交易底下，記帳、刪交易時一起刷新 */
    tax: (ledgerId: string) => ["entries", ledgerId, "tax"] as const,
  },
  /** 報稅對象（配偶、家人） */
  taxPeople: (ledgerId: string) => ["tax-people", ledgerId] as const,
  /** 收據照片的短效簽名網址（里程碑 11 PR C），用路徑當鍵；路徑換了就是新的一張 */
  receiptUrl: (path: string) => ["receipt-url", path] as const,

  reports: {
    all: (ledgerId: string) => ["reports", ledgerId] as const,
    income: (ledgerId: string, from: string, to: string) => ["reports", ledgerId, "income", from, to] as const,
    balance: (ledgerId: string, asOf: string) => ["reports", ledgerId, "balance", asOf] as const,
    cashflow: (ledgerId: string, from: string, to: string) => ["reports", ledgerId, "cashflow", from, to] as const,
    monthly: (ledgerId: string, from: string, to: string) => ["reports", ledgerId, "monthly", from, to] as const,
    netWorth: (ledgerId: string, from: string, to: string) => ["reports", ledgerId, "net-worth", from, to] as const,
    netWorthAt: (ledgerId: string, dates: readonly string[]) => ["reports", ledgerId, "net-worth-at", ...dates] as const,
    daily: (ledgerId: string, from: string, to: string) => ["reports", ledgerId, "daily", from, to] as const,
    categoryStats: (ledgerId: string, asOf: string) => ["reports", ledgerId, "category-stats", asOf] as const,
    goals: (ledgerId: string, asOf: string) => ["reports", ledgerId, "goals", asOf] as const,
  },

  inbox: {
    all: (ledgerId: string) => ["inbox", ledgerId] as const,
    pending: (ledgerId: string) => ["inbox", ledgerId, "pending"] as const,
    recurring: (ledgerId: string) => ["inbox", ledgerId, "recurring"] as const,
    rules: (ledgerId: string) => ["inbox", ledgerId, "rules"] as const,
    /** 從待確認匣確認入帳的固定支出交易 id（回顧卡的最大三筆要排除） */
    recurringEntries: (ledgerId: string) => ["inbox", ledgerId, "recurring-entries"] as const,
  },
};
