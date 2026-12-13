"use client";

import { formatTWD } from "./format";
import { isZero } from "./report-model";
import { albumSummaryParts, yearImageFileName, type YearReview } from "./year-review-model";

/**
 * 年度回顧的相簿存成圖片（里程碑 12 PR B）：用瀏覽器內建的 canvas 自己畫，不加套件。
 * 霞鶩文楷是依字切成很多小檔的網路字型，畫之前先用 document.fonts.load 載入圖裡用到的字，中文才不會變成系統字。
 * 圖一律用淺色紙張（跟深淺色主題無關），1080×1350（4:5）。
 */

const WIDTH = 1080;
const HEIGHT = 1350;

const HAND = '"LXGW WenKai TC", Huninn, "Noto Sans TC", serif';
const SANS = 'Huninn, "Noto Sans TC", "PingFang TC", sans-serif';

/** 淺色主題的紙、卡片、墨水色（globals.css） */
const INK = {
  background: "#efe7da",
  card: "#fffdf9",
  line: "#e6dccb",
  text: "#2b2420",
  muted: "#6f6156",
} as const;

/** 拍立得依月份輪流的三種淡色與字色（跟畫面一樣：橘、粉、天藍） */
const TINTS = [
  { fill: "#ffedd5", text: "#c2410c" },
  { fill: "#fce7f3", text: "#be185d" },
  { fill: "#e0f2fe", text: "#0369a1" },
] as const;
const TILTS = [-2, 1, -1, 2] as const;

/** 先載入圖裡用到的字，免得 canvas 畫的時候字型還沒到 */
async function loadFonts(texts: string[]): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  const all = texts.join("");
  await Promise.all([
    document.fonts.load(`64px ${HAND}`, all),
    document.fonts.load(`bold 64px ${HAND}`, all),
    document.fonts.load(`bold 30px ${SANS}`, all),
  ]).catch(() => undefined);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** 字太長就縮小字級，直到放得進 maxWidth（最小 minSize） */
function fitFont(ctx: CanvasRenderingContext2D, text: string, family: string, size: number, maxWidth: number, minSize = 20): number {
  let s = size;
  ctx.font = `${s}px ${family}`;
  while (s > minSize && ctx.measureText(text).width > maxWidth) {
    s -= 1;
    ctx.font = `${s}px ${family}`;
  }
  return s;
}

/** 畫出相簿那一張，回傳 PNG 檔 */
export async function drawYearAlbum(review: YearReview): Promise<File> {
  const title = `${review.year} 年的相簿`;
  const summary = albumSummaryParts(review).join("・");
  const sign = "—— 12/31 的你";
  const amounts = review.months.map((m) => (isZero(m.expense) ? "沒記到" : formatTWD(m.expense)));
  const labels = review.months.map((_, i) => `${i + 1} 月`);
  await loadFonts([title, summary, sign, ...amounts, ...labels, "0123456789$,"]);

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("這個瀏覽器不能畫圖");

  // 底色與卡片
  ctx.fillStyle = INK.background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.save();
  ctx.shadowColor = "rgba(43, 36, 32, 0.12)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 6;
  roundRect(ctx, 48, 48, WIDTH - 96, HEIGHT - 96, 24);
  ctx.fillStyle = INK.card;
  ctx.fill();
  ctx.restore();
  roundRect(ctx, 70, 70, WIDTH - 140, HEIGHT - 140, 12);
  ctx.strokeStyle = INK.line;
  ctx.lineWidth = 3;
  ctx.stroke();

  // 標題
  const left = 120;
  const right = WIDTH - 120;
  ctx.fillStyle = INK.text;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.font = `64px ${HAND}`;
  ctx.fillText(title, left, 210);

  // 12 張拍立得：4 欄 × 3 列
  const gap = 36;
  const cellW = (right - left - gap * 3) / 4;
  const cellH = 236;
  const pad = 14;
  const photoH = Math.round((cellW - pad * 2) * 0.75);
  review.months.forEach((m, i) => {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const x = left + col * (cellW + gap);
    const y = 270 + row * (cellH + 44);
    const empty = isZero(m.expense);
    const tint = TINTS[i % TINTS.length];

    ctx.save();
    ctx.translate(x + cellW / 2, y + cellH / 2);
    ctx.rotate((TILTS[col] * Math.PI) / 180);
    ctx.translate(-cellW / 2, -cellH / 2);

    ctx.save();
    ctx.shadowColor = "rgba(43, 36, 32, 0.14)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    roundRect(ctx, 0, 0, cellW, cellH, 6);
    ctx.fillStyle = INK.card;
    ctx.fill();
    ctx.restore();
    roundRect(ctx, 0, 0, cellW, cellH, 6);
    ctx.strokeStyle = INK.line;
    ctx.lineWidth = 2;
    ctx.stroke();

    roundRect(ctx, pad, pad, cellW - pad * 2, photoH, 4);
    if (empty) {
      ctx.setLineDash([10, 8]);
      ctx.strokeStyle = INK.line;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = tint.fill;
      ctx.fill();
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = empty ? INK.muted : tint.text;
    const amount = amounts[i];
    const size = fitFont(ctx, amount, SANS, 34, cellW - pad * 2 - 12, 22);
    ctx.font = `${empty ? "" : "bold "}${size}px ${empty ? HAND : SANS}`;
    ctx.fillText(amount, cellW / 2, pad + photoH / 2 + 2);

    ctx.fillStyle = INK.text;
    ctx.font = `36px ${HAND}`;
    ctx.fillText(labels[i], cellW / 2, pad + photoH + (cellH - pad - photoH) / 2);
    ctx.restore();
  });

  // 底下一行與署名
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK.text;
  fitFont(ctx, summary, HAND, 40, right - left);
  ctx.fillText(summary, left, 1150);
  ctx.textAlign = "right";
  ctx.fillStyle = INK.muted;
  ctx.font = `34px ${HAND}`;
  ctx.fillText(sign, right, 1222);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("圖片做不出來");
  return new File([blob], yearImageFileName(review.year), { type: "image/png" });
}

export type SaveResult = "shared" | "downloaded" | "cancelled";

/** 手機、平板（主要用手指點）才叫分享選單；電腦一律下載 */
function prefersShare(file: File): boolean {
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function") return false;
  if (!window.matchMedia?.("(pointer: coarse)").matches) return false;
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

function download(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 存圖：手機跳出分享選單（選「儲存影像」存進相簿），電腦下載 PNG。
 * 一定要在按下的同一個事件裡、沒有 await 之前就呼叫 navigator.share：iPhone 的 Safari 只在按下後很短的時間內允許，
 * 所以圖要事先畫好（drawYearAlbum）再傳進來。使用者在分享選單按取消就什麼都不做。
 */
export async function saveImage(file: File): Promise<SaveResult> {
  if (prefersShare(file)) {
    try {
      await navigator.share({ files: [file] });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
      // 其他錯誤（例如 NotAllowedError）改用下載
    }
  }
  download(file);
  return "downloaded";
}
