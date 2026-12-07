import { NextResponse, type NextRequest } from "next/server";
import { aiReadAllowed } from "@/lib/ai/access";
import { AI_READ_MODEL, readImageWithClaude, type ReadImageMediaType, type ReadImageResult } from "@/lib/ai/read-claude";
import { fakeModeEnabled, fakeReadOutput } from "@/lib/ai/read-fake";
import { AI_READ_LIMITS, mergeCandidates, problemMessage, toCandidates, type Candidate, type ImageResult } from "@/lib/ai/read-model";
import { createRateLimiter } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

/**
 * 截圖 AI 讀取（里程碑 9）：收 1～5 張截圖，每張各請 Claude 讀一次，合併後回傳候選清單。
 * 截圖只在這個請求的記憶體裡，不寫資料庫、不放 Storage、不記日誌；只記一筆用量（張數、token、模型）。
 * 讀出來的東西不會自動入帳：前端給使用者勾選後才呼叫 add_inbox_ai_items 放進待確認匣。
 */

// 一張圖最多約 4 分鐘（逾時 2 分鐘、重試一次），各張平行
export const maxDuration = 300;

// 防程式出錯連發（不是花費上限）：每個帳號每分鐘最多 20 次（前端每張截圖各送一次，一批最多 5 次）
const limiter = createRateLimiter(20, 60_000);

const PRIVATE = { "Cache-Control": "private, no-store" };

function fail(status: number, error: string, headers: Record<string, string> = {}) {
  return NextResponse.json({ error }, { status, headers: { ...PRIVATE, ...headers } });
}

/** 使用者那邊的今天（推斷年份用）；跟伺服器差太多就用台灣時間 */
function resolveToday(raw: FormDataEntryValue | null): string {
  const server = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return server;
  const diff = Math.abs(Date.parse(raw) - Date.parse(server));
  return Number.isFinite(diff) && diff <= 2 * 86_400_000 ? raw : server;
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return fail(401, "需要登入");
  // 名單外的帳號當作這個功能不存在
  if (!aiReadAllowed(userId)) return fail(404, "找不到這個功能");

  const limit = limiter(userId);
  if (!limit.ok) return fail(429, "讀取太頻繁，請稍後再試", { "Retry-After": String(limit.retryAfterSec) });

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > AI_READ_LIMITS.maxTotalBytes) return fail(413, "截圖太大，請少選幾張或截小一點");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "上傳的資料格式不正確");
  }
  const files = form.getAll("images").filter((f): f is File => typeof f !== "string");
  if (files.length === 0) return fail(400, "請選一張截圖");
  if (files.length > AI_READ_LIMITS.maxImages) return fail(400, `一次最多 ${AI_READ_LIMITS.maxImages} 張`);
  if (files.reduce((n, f) => n + f.size, 0) > AI_READ_LIMITS.maxTotalBytes) return fail(413, "截圖太大，請少選幾張或截小一點");
  if (files.some((f) => !(AI_READ_LIMITS.mediaTypes as readonly string[]).includes(f.type))) {
    return fail(415, "只能讀 JPEG、PNG 或 WebP 圖片");
  }
  const today = resolveToday(form.get("today"));
  // 前端每張截圖各送一次：position 是這張在使用者那一批裡的位置（0 起算），只影響回傳的編號與假結果
  const rawPosition = Number(form.get("position") ?? 0);
  const position = Number.isInteger(rawPosition) && rawPosition >= 0 && rawPosition < AI_READ_LIMITS.maxImages ? rawPosition : 0;

  const fake = fakeModeEnabled();
  const results: ReadImageResult[] = await Promise.all(
    files.map(async (file, i) => {
      if (fake) return { output: fakeReadOutput(position + i), problem: null, model: "fake", inputTokens: 0, outputTokens: 0 };
      const buffer = Buffer.from(await file.arrayBuffer());
      return readImageWithClaude(buffer, file.type as ReadImageMediaType);
    }),
  );

  // 用量紀錄：寫失敗不影響這次讀取的結果
  const { error: usageError } = await supabase.from("ai_reads").insert({
    images: files.length,
    input_tokens: results.reduce((n, r) => n + r.inputTokens, 0),
    output_tokens: results.reduce((n, r) => n + r.outputTokens, 0),
    model: fake ? "fake" : (results.find((r) => r.output)?.model ?? AI_READ_MODEL),
    ok: results.some((r) => r.output),
  });
  if (usageError) console.error("[ai-read] 用量紀錄寫入失敗", usageError.code);

  if (results.every((r) => r.problem === "not_configured")) return fail(503, problemMessage("not_configured"));

  const images: ImageResult[] = [];
  const perImage: Candidate[][] = [];
  let dropped = 0;
  results.forEach((r, image) => {
    if (!r.output) {
      images.push({ image, kind: "other", problem: problemMessage(r.problem ?? "failed") });
      perImage.push([]);
      return;
    }
    const converted = toCandidates(r.output, image, today);
    dropped += converted.dropped;
    perImage.push(converted.candidates);
    const nothing = converted.candidates.length === 0;
    images.push({
      image,
      kind: r.output.kind,
      problem: nothing ? (r.output.unreadable_reason?.slice(0, 100) || "這張沒有讀到交易。") : null,
    });
  });

  return NextResponse.json({ images, candidates: mergeCandidates(perImage), dropped }, { headers: PRIVATE });
}
