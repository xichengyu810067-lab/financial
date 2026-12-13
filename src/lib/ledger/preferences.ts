/**
 * 記帳習慣（存在瀏覽器 localStorage，以帳本為鍵）：
 * 下次開啟記帳面板時預設帶入上次使用的帳戶。讀寫都包 try/catch，
 * 無痕模式或被封鎖時靜默失敗。
 */

export interface LastAccounts {
  expenseFrom?: string;
  incomeTo?: string;
  transferFrom?: string;
  transferTo?: string;
}

const KEY_PREFIX = "financial:last-accounts:";

export function readLastAccounts(ledgerId: string): LastAccounts {
  try {
    const raw = window.localStorage.getItem(KEY_PREFIX + ledgerId);
    return raw ? (JSON.parse(raw) as LastAccounts) : {};
  } catch {
    return {};
  }
}

export function writeLastAccounts(ledgerId: string, patch: LastAccounts): void {
  try {
    const next = { ...readLastAccounts(ledgerId), ...patch };
    window.localStorage.setItem(KEY_PREFIX + ledgerId, JSON.stringify(next));
  } catch {
    // ignore
  }
}

/** 今天這一頁收起過的回顧卡月份（YYYY-MM）；只記最後一次，下個月的卡不受影響 */
const REVIEW_KEY_PREFIX = "financial:review-dismissed:";

export function readDismissedReview(ledgerId: string): string | null {
  try {
    return window.localStorage.getItem(REVIEW_KEY_PREFIX + ledgerId);
  } catch {
    return null;
  }
}

export function writeDismissedReview(ledgerId: string, month: string): void {
  try {
    window.localStorage.setItem(REVIEW_KEY_PREFIX + ledgerId, month);
  } catch {
    // ignore
  }
}

/** 今天這一頁收起過的年度回顧年份（YYYY）；跟月底卡分開記，收起年度卡不影響 12 月卡 */
const YEAR_REVIEW_KEY_PREFIX = "financial:year-review-dismissed:";

export function readDismissedYearReview(ledgerId: string): string | null {
  try {
    return window.localStorage.getItem(YEAR_REVIEW_KEY_PREFIX + ledgerId);
  } catch {
    return null;
  }
}

export function writeDismissedYearReview(ledgerId: string, year: number): void {
  try {
    window.localStorage.setItem(YEAR_REVIEW_KEY_PREFIX + ledgerId, String(year));
  } catch {
    // ignore
  }
}
