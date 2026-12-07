import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { READ_SYSTEM_PROMPT, ReadOutputSchema, type ReadOutput, type ReadProblemCode } from "./read-model";

/**
 * 呼叫 Claude 讀一張截圖（里程碑 9）。只在伺服器執行：金鑰在 ANTHROPIC_API_KEY，瀏覽器拿不到。
 * 截圖只在這個請求的記憶體裡，送出後不保存；錯誤只回類型，不回原始訊息（可能含請求內容）。
 */

export const AI_READ_MODEL = "claude-opus-5-5";

export type ReadImageMediaType = "image/jpeg" | "image/png" | "image/webp";

export interface ReadImageResult {
  output: ReadOutput | null;
  problem: ReadProblemCode | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

let client: Anthropic | null = null;

function getClient(): Anthropic | null {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  // 一張圖最多兩分鐘、失敗重試一次：最差約 4 分鐘，在路由的 maxDuration（300 秒）以內
  client ??= new Anthropic({ timeout: 120_000, maxRetries: 1 });
  return client;
}

export function aiReadConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export async function readImageWithClaude(data: Buffer, mediaType: ReadImageMediaType): Promise<ReadImageResult> {
  const empty = { output: null, model: AI_READ_MODEL, inputTokens: 0, outputTokens: 0 };
  const anthropic = getClient();
  if (!anthropic) return { ...empty, problem: "not_configured" };

  try {
    const response = await anthropic.beta.messages.parse({
      model: AI_READ_MODEL,
      max_tokens: 16000,
      system: READ_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: data.toString("base64") } },
            { type: "text", text: "把這張截圖上的交易抄出來。" },
          ],
        },
      ],
      output_config: { effort: "medium", format: betaZodOutputFormat(ReadOutputSchema) },
      // 安全分類器誤拒時，由 API 在同一個請求裡改用其他模型接手（官方建議預設開啟）
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });

    const usage = {
      model: response.model,
      inputTokens: response.usage.input_tokens + (response.usage.cache_creation_input_tokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0),
      outputTokens: response.usage.output_tokens,
    };
    if (response.stop_reason === "refusal") return { ...usage, output: null, problem: "refused" };
    if (response.stop_reason === "max_tokens") return { ...usage, output: null, problem: "too_long" };
    if (!response.parsed_output) return { ...usage, output: null, problem: "unparsable" };
    return { ...usage, output: response.parsed_output, problem: null };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      console.error("[ai-read] 金鑰無效或沒有權限");
      return { ...empty, problem: "not_configured" };
    }
    if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError || error instanceof Anthropic.APIConnectionError) {
      console.error("[ai-read] Anthropic 忙線、逾時或連不上", error instanceof Anthropic.APIError ? error.status : "connection");
      return { ...empty, problem: "busy" };
    }
    if (error instanceof Anthropic.APIError) {
      console.error("[ai-read] Anthropic API 錯誤", error.status);
      return { ...empty, problem: "failed" };
    }
    if (error instanceof Anthropic.AnthropicError) {
      // 例如輸出不符合格式（SDK 解析失敗）
      console.error("[ai-read] 回應解析失敗");
      return { ...empty, problem: "unparsable" };
    }
    throw error;
  }
}
