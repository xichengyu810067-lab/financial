/**
 * Turnstile 失敗時給使用者看的話。錯誤代碼見
 * https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/
 *
 * 分清楚三種情況，使用者才知道該怎麼辦：
 * - 沒載入（script 抓不到）：網路或擋廣告的擴充功能
 * - 沒通過（300xxx、600xxx）：Cloudflare 覺得像機器人，例如內嵌在 App 裡的瀏覽器；換瀏覽器通常就好
 * - 設定錯（site key、網域）：使用者無能為力，要管理員處理
 */
export const CAPTCHA_LOAD_FAILED = "人機驗證沒有載入。請檢查網路，或暫停擋廣告的擴充功能後重新整理頁面。";

export function captchaErrorMessage(code: string | undefined): string {
  const c = code ?? "";
  if (["110100", "110110", "110200", "400020"].includes(c)) {
    return "人機驗證的設定有問題，暫時無法登入；請稍後再試，一直這樣請告訴管理員。";
  }
  if (c === "110500") return "這個瀏覽器不支援人機驗證，請改用最新版的 Chrome、Safari 或 Edge。";
  if (["110600", "110620", "110630", "110640"].includes(c)) return "人機驗證逾時，請重新整理頁面再試一次。";
  if (c === "200100") return "裝置的時間不正確，請校正時間後重新整理頁面。";
  return "人機驗證沒有通過。請重新整理頁面再試；還是不行的話，換一個瀏覽器（例如 Chrome、Safari）。";
}
