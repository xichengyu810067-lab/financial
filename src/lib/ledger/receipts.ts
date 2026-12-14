"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePrepError, prepareImage } from "@/lib/ai/image-prep";
import { createClient } from "@/lib/supabase/client";
import { todayISO } from "./format";
import { keys } from "./keys";
import { RECEIPT_BUCKET, RECEIPT_IMAGE, receiptPath } from "./receipt-model";

/**
 * 收據照片（里程碑 11 PR C）：壓縮、上傳、簽名網址、刪檔。
 *
 * 照片換掉、拿掉，或交易刪掉（含還原備份、到期）時，資料庫觸發器把舊路徑記進 receipt_trash；
 * 這裡的 purgeReceiptTrash 用 Storage API 刪檔，再刪掉那幾列。刪檔失敗就留著，下次再刪。
 */

/** 選到的照片壓成 JPEG：長邊 1600 px、目標 300 KB。HEIC 能不能解看瀏覽器（同里程碑 9） */
export function prepareReceipt(file: Blob): Promise<Blob> {
  return prepareImage(file, {
    ...RECEIPT_IMAGE,
    messages: { cannotOpen: "這張照片打不開（可能是 HEIC 格式），請改拍一張或選 JPEG", tooBig: "這張照片太大，請重拍一張" },
  });
}

export { ImagePrepError };

/** 上傳到 <帳本>/<交易>/<隨機>.jpg，回傳路徑。不覆蓋：換照片是放新的、刪舊的 */
export async function uploadReceipt(ledgerId: string, entryId: string, blob: Blob): Promise<string> {
  const path = receiptPath(ledgerId, entryId, crypto.randomUUID());
  const { error } = await createClient()
    .storage.from(RECEIPT_BUCKET)
    .upload(path, blob, { contentType: "image/jpeg", upsert: false, cacheControl: "3600" });
  if (error) throw new Error(`收據照片上傳失敗：${error.message}`);
  return path;
}

/** 直接刪檔（上傳後寫資料庫失敗時收回剛放的那張） */
export async function removeReceiptFiles(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  await createClient().storage.from(RECEIPT_BUCKET).remove(paths);
}

const purging = new Map<string, Promise<number>>();

/** 刪掉待刪清單裡的照片檔；同一本帳本同時只跑一次。回傳刪了幾張 */
export function purgeReceiptTrash(ledgerId: string): Promise<number> {
  const running = purging.get(ledgerId);
  if (running) return running;
  const job = (async () => {
    const supabase = createClient();
    let total = 0;
    // 一次 100 張；每輪都刪得掉才繼續，避免出錯時一直重試
    for (let round = 0; round < 20; round += 1) {
      const { data, error } = await supabase.from("receipt_trash").select("path").eq("ledger_id", ledgerId).order("created_at").limit(100);
      if (error || !data || data.length === 0) break;
      const paths = data.map((r) => r.path);
      const removed = await supabase.storage.from(RECEIPT_BUCKET).remove(paths);
      if (removed.error) break;
      const cleared = await supabase.from("receipt_trash").delete().in("path", paths);
      if (cleared.error) break;
      total += paths.length;
      if (paths.length < 100) break;
    }
    return total;
  })().finally(() => purging.delete(ledgerId));
  purging.set(ledgerId, job);
  return job;
}

/** 簽名網址的有效時間（秒）；畫面上的快取比它短，過期前就換一個 */
const SIGNED_URL_SECONDS = 600;

/** 照片的短效簽名網址（私人 bucket 不能直接用公開網址） */
export function useReceiptUrl(path: string | null | undefined) {
  return useQuery({
    queryKey: keys.receiptUrl(path ?? ""),
    enabled: Boolean(path),
    staleTime: (SIGNED_URL_SECONDS - 120) * 1000,
    gcTime: (SIGNED_URL_SECONDS - 120) * 1000,
    queryFn: async (): Promise<string> => {
      const { data, error } = await createClient().storage.from(RECEIPT_BUCKET).createSignedUrl(path!, SIGNED_URL_SECONDS);
      if (error || !data) throw new Error("收據照片載入失敗");
      return data.signedUrl;
    },
  });
}

const EXPIRY_KEY_PREFIX = "financial:receipts-checked:";

/**
 * 打開平台時檢查到期的收據照片（每天最多一次，記在 localStorage）：
 * expire_receipts 把 Y+6 年 6 月 1 日起到期的照片拿掉、舊路徑記進待刪清單，再刪檔。
 * 順便清掉之前沒刪成功的檔案。
 */
export function useReceiptExpiry(ledgerId: string | undefined) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!ledgerId) return;
    const today = todayISO();
    const key = EXPIRY_KEY_PREFIX + ledgerId;
    try {
      if (window.localStorage.getItem(key) === today) return;
    } catch {
      // 不能用 localStorage（例如隱私模式）就每次打開都檢查，量很小
    }
    let cancelled = false;
    void (async () => {
      const { data, error } = await createClient().rpc("expire_receipts", { p_ledger: ledgerId });
      if (error || cancelled) return;
      await purgeReceiptTrash(ledgerId);
      try {
        window.localStorage.setItem(key, today);
      } catch {
        // 同上
      }
      if (data && data > 0) await queryClient.invalidateQueries({ queryKey: keys.entries.tax(ledgerId) });
    })();
    return () => {
      cancelled = true;
    };
  }, [ledgerId, queryClient]);
}
