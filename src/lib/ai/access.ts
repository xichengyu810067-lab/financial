/**
 * 誰能用截圖 AI 讀取（里程碑 9 決定：只開給使用者本人）。
 * 白名單放在伺服器環境變數 AI_READ_ALLOWED_USER_IDS（逗號分隔的使用者 id），之後加人不用改程式。
 */
export function parseAllowList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[0-9a-f-]{36}$/.test(s)),
  );
}

export function aiReadAllowed(userId: string | null | undefined, raw = process.env.AI_READ_ALLOWED_USER_IDS): boolean {
  if (!userId) return false;
  return parseAllowList(raw).has(userId.toLowerCase());
}
