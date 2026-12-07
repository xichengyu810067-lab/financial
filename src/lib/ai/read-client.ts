"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import type { Json } from "@/lib/supabase/database.types";
import { unwrapRows, withNumericAmount } from "@/lib/ledger/db";
import { invalidateAfter } from "@/lib/ledger/invalidate";
import { keys } from "@/lib/ledger/keys";
import { toInboxPayload, type Candidate, type ImageResult } from "./read-model";
import { duplicateMap, monthStartIso, rowsToPayload, summarizeUsage, type DuplicateReason, type ReviewRow } from "./review-model";

/**
 * 讀截圖的瀏覽器端（里程碑 9 PR B）：每張截圖各送一次 /api/ai/read（才能一張張顯示進度），
 * 查重複、把勾選的放進待確認匣、設定頁的用量。
 */

export class ReadRequestError extends Error {}

export interface OneImageResult {
  image: ImageResult;
  candidates: Candidate[];
  dropped: number;
}

/** 使用者這邊的今天（推斷截圖上沒寫的年份用） */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 讀一張截圖；回來的 image 編號改成這批裡的位置 */
export async function readOneScreenshot(blob: Blob, index: number, signal?: AbortSignal): Promise<OneImageResult> {
  const form = new FormData();
  form.append("images", blob, `screenshot-${index + 1}.jpg`);
  form.append("today", localToday());
  form.append("position", String(index));
  let res: Response;
  try {
    res = await fetch("/api/ai/read", { method: "POST", body: form, signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ReadRequestError("連線失敗，請檢查網路後再試");
  }
  const body = (await res.json().catch(() => null)) as { error?: string; images?: ImageResult[]; candidates?: Candidate[]; dropped?: number } | null;
  if (!res.ok || !body?.images?.[0]) {
    if (res.status === 429) throw new ReadRequestError("讀取太頻繁，請等一分鐘再試");
    throw new ReadRequestError(body?.error ?? "讀取失敗，請稍後再試");
  }
  return {
    image: { ...body.images[0], image: index },
    candidates: (body.candidates ?? []).map((c) => ({ ...c, image: index })),
    dropped: body.dropped ?? 0,
  };
}

/** 哪些候選項目已在待確認匣、哪些可能重複（以候選項目的位置為鍵） */
export async function findDuplicates(ledgerId: string, candidates: Candidate[]): Promise<Map<number, DuplicateReason>> {
  if (candidates.length === 0) return new Map();
  const rows = unwrapRows(
    await createClient().rpc("find_possible_duplicates", {
      p_ledger: ledgerId,
      p_items: candidates.map(toInboxPayload) as unknown as Json,
    }),
  );
  return duplicateMap(rows);
}

/** 把勾選的項目放進待確認匣（全有或全無；有發票號碼而且已經在的會略過） */
export function useAddAiItems() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ ledgerId, rows }: { ledgerId: string; rows: ReviewRow[] }) => {
      const payload = rowsToPayload(rows);
      const added = unwrapRows(
        await createClient().rpc("add_inbox_ai_items", { p_ledger: ledgerId, p_items: payload as unknown as Json }),
      ).map(withNumericAmount);
      return { added: added.length, skipped: payload.length - added.length };
    },
    onSuccess: (_r, { ledgerId }) => invalidateAfter(queryClient, "inboxItem", ledgerId),
  });
}

/** 本月讀了幾張、約花多少美元（依 ai_reads 的 token 數估算） */
export function useAiUsageThisMonth(enabled: boolean) {
  const since = monthStartIso();
  return useQuery({
    queryKey: keys.aiUsage(since),
    enabled,
    queryFn: async () => {
      const rows = unwrapRows(
        await createClient().from("ai_reads").select("images, input_tokens, output_tokens, model").gte("created_at", since).limit(5000),
      );
      return summarizeUsage(rows);
    },
  });
}
