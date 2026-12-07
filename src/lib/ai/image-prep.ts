import { AI_READ_LIMITS } from "./read-model";

/**
 * 截圖上傳前在瀏覽器先縮圖、轉 JPEG（里程碑 9 PR B）：
 * 長邊超過 2576 px 才縮（Claude 讀圖的上限，再大也只會被縮小，白花上傳時間）；
 * 一律轉成 JPEG，順便把 PNG 截圖變小，也讓 iPhone 選到的 HEIC 在瀏覽器能解的情況下照樣能用。
 */

/** 長邊不超過 max，等比例縮小（不放大），回傳整數像素 */
export function fitLongEdge(width: number, height: number, max: number = AI_READ_LIMITS.maxLongEdge): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max) return { width: Math.round(width), height: Math.round(height) };
  const scale = max / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 一張圖上傳的大小上限：每張各送一次請求，留一點給表單欄位 */
export const MAX_IMAGE_BYTES = AI_READ_LIMITS.maxTotalBytes - 100_000;

export class ImagePrepError extends Error {}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new ImagePrepError("這張圖轉檔失敗，請換一張"))), "image/jpeg", quality),
  );
}

/** 解圖、縮圖、轉 JPEG；太大就降畫質再試。解不開（例如瀏覽器不支援的格式）丟 ImagePrepError */
export async function prepareImage(file: Blob): Promise<Blob> {
  if (file.type && !file.type.startsWith("image/")) throw new ImagePrepError("只能選圖片");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImagePrepError("這張圖打不開（可能是 HEIC 格式），請改用截圖或 JPEG");
  }
  try {
    const size = fitLongEdge(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImagePrepError("這個瀏覽器不能處理圖片");
    // JPEG 沒有透明：先鋪白底，透明的 PNG 截圖才不會變黑
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    for (const quality of [0.85, 0.7, 0.55]) {
      const blob = await toJpeg(canvas, quality);
      if (blob.size <= MAX_IMAGE_BYTES) return blob;
    }
    throw new ImagePrepError("這張圖太大，請截小一點");
  } finally {
    bitmap.close();
  }
}
