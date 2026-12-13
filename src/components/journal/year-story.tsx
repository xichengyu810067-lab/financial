"use client";

import Link from "next/link";
import { ImageDown } from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { getColor } from "@/lib/ledger/colors";
import { formatTWD } from "@/lib/ledger/format";
import { isZero } from "@/lib/ledger/report-model";
import { drawYearAlbum, saveImage } from "@/lib/ledger/year-image";
import { albumSummaryParts, YEAR_CARD_LABELS, type YearCardKey, type YearReview } from "@/lib/ledger/year-review-model";
import { PickPolaroid } from "./pick-polaroid";

interface YearStoryProps {
  review: YearReview;
  /** 要顯示的卡片順序（resolveCardOrder 的結果） */
  order: YearCardKey[];
  /** 今天這一頁才有：按「收起」 */
  onDismiss?: () => void;
  className?: string;
}

/** 相簿裡 12 張拍立得的傾斜與底色；底色依月份輪流，不代表類別 */
const ALBUM_TILTS = ["-rotate-2", "rotate-1", "-rotate-1", "rotate-2"] as const;
const ALBUM_TINTS = ["orange", "pink", "sky"] as const;

/**
 * 年度回顧（里程碑 12，B 相簿＋C 翻頁融合）：一張講一件事，點卡片右半邊或「下一張」往下翻。
 * 每次打開都從第一張開始；最後一張不會自動繞回，按「從頭再看」才回去。
 * 郵票、拍立得傾斜、記帳格子都只是裝飾（aria-hidden），數字都寫在字裡。
 */
export function YearStory({ review, order, onDismiss, className }: YearStoryProps) {
  const [index, setIndex] = useState(0);
  const count = order.length;
  const current = Math.min(index, count - 1);
  const key = order[current];
  const last = current === count - 1;

  const prev = () => setIndex((i) => Math.max(0, Math.min(i, count - 1) - 1));
  const next = () => setIndex((i) => Math.min(count - 1, i + 1));
  const restart = () => setIndex(0);

  // 點卡片左半邊翻回、右半邊翻下一張；點到連結或按鈕時照它自己的動作
  const onTap = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("a, button")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX - rect.left < rect.width / 2) prev();
    else next();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      prev();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      next();
    }
  };

  const position = `第 ${current + 1} 張，共 ${count} 張：${YEAR_CARD_LABELS[key]}`;

  return (
    <section aria-label={`${review.year} 年度回顧`} className={cn("rounded-[10px] bg-card p-1.5 ring-1 ring-border shadow-paper", className)}>
      <div className="rounded-[6px] border border-line px-5 pt-4 pb-2 sm:px-7">
        <div aria-hidden className="flex gap-1.5">
          {order.map((k, i) => (
            <span key={k} className={cn("h-1.5 flex-1 rounded-full", i <= current ? "bg-primary" : "bg-muted")} />
          ))}
        </div>
        <p className="sr-only" aria-live="polite">
          {position}
        </p>

        {/* 滑鼠點左右半邊翻頁；鍵盤用左右鍵或下面的按鈕。外框不隨翻頁重建，鍵盤焦點才不會掉 */}
        <div
          role="group"
          aria-label={position}
          tabIndex={0}
          onClick={onTap}
          onKeyDown={onKeyDown}
          className="mt-4 h-[25rem] cursor-pointer overflow-x-hidden overflow-y-auto rounded-[4px] px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div key={key} className="h-full animate-in fade-in duration-300 motion-reduce:animate-none">
            {key === "total" && <TotalCard review={review} />}
            {key === "top" && <TopCard review={review} />}
            {key === "categories" && <CategoriesCard review={review} />}
            {key === "saved" && <SavedCard review={review} />}
            {key === "album" && <AlbumCard review={review} />}
          </div>
        </div>

        <div className="mt-2 flex items-center gap-1">
          {onDismiss && (
            <Button variant="ghost" size="sm" onClick={onDismiss} className="-ml-2 text-muted-foreground">
              收起
            </Button>
          )}
          <span aria-hidden className="mx-auto text-xs text-muted-foreground tabular-nums">
            {current + 1} / {count}
          </span>
          <Button variant="ghost" size="sm" onClick={prev} disabled={current === 0}>
            上一張
          </Button>
          <Button variant="ghost" size="sm" onClick={last ? restart : next} className="-mr-2 font-bold text-primary">
            {last ? "從頭再看" : "下一張"}
          </Button>
        </div>
      </div>
    </section>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <h3 className="font-hand text-[22px] leading-snug">{children}</h3>;
}

function TotalCard({ review }: { review: YearReview }) {
  const { year, total, perDay, diff } = review;
  return (
    <div className="relative flex h-full flex-col pt-1">
      <div aria-hidden className="pointer-events-none absolute top-1.5 right-1">
        <span className="absolute -top-1 -left-9 size-12 rounded-full border-2 border-muted-foreground/30" />
        <span className="relative grid h-[78px] w-[76px] bg-card p-1 text-center outline-2 outline-primary outline-dashed">
          <span className="grid h-full place-content-center rounded-[2px] bg-accent">
            <span className="font-hand text-[21px] leading-none font-bold text-primary tabular-nums">{year}</span>
            <span className="mt-1 text-[11px] text-muted-foreground">年</span>
          </span>
        </span>
      </div>
      <p className="font-hand text-[19px]">親愛的自己：</p>
      {isZero(total) ? (
        <p className="my-auto pb-10 text-center font-hand text-[26px]">這一年沒有記到支出</p>
      ) : (
        <div className="my-auto pb-10 text-center">
          <p className="font-hand text-[22px]">這一年你花了</p>
          <p className="font-hand text-[44px] leading-tight tabular-nums sm:text-[52px]">{formatTWD(total)}</p>
          <p className="mt-2 text-sm text-muted-foreground tabular-nums">大約是每天 {formatTWD(perDay)}</p>
          {diff !== null && (
            <p className="mt-5 font-hand text-[19px]">
              {isZero(diff) ? (
                `跟 ${year - 1} 年花得一樣多`
              ) : (
                <>
                  比 {year - 1} 年{diff > 0 ? "多花了" : "少花了"}
                  <span className={cn("ml-1.5 tabular-nums", diff > 0 ? "text-expense" : "text-income")}>{formatTWD(Math.abs(diff))}</span>
                </>
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function TopCard({ review }: { review: YearReview }) {
  return (
    <div className="pt-1">
      <Title>最貴的三筆</Title>
      {review.top.length > 0 ? (
        <ol className="mt-8 grid grid-cols-3 gap-2.5 sm:max-w-md sm:gap-4">
          {review.top.map((pick, i) => (
            <PickPolaroid key={pick.id} pick={pick} index={i} />
          ))}
        </ol>
      ) : (
        <p className="mt-10 font-hand text-[19px]">這一年的支出都是固定支出，沒有可以列的</p>
      )}
      <p className="mt-8 text-xs text-muted-foreground">固定支出（從待確認匣入帳的）不算在內</p>
    </div>
  );
}

function CategoriesCard({ review }: { review: YearReview }) {
  return (
    <div className="pt-1">
      <Title>錢主要花在</Title>
      <ol className="mt-6 grid gap-5 sm:max-w-md">
        {review.categories.map((c) => (
          <li key={c.name}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate font-hand text-[19px]">{c.name}</span>
              <span className="text-sm font-bold tabular-nums">{formatTWD(c.amount)}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <span aria-hidden className="h-3 flex-1 overflow-hidden rounded-full bg-muted">
                <span className={cn("block h-full rounded-full opacity-80", getColor(c.color).dot)} style={{ width: `${c.percent}%` }} />
              </span>
              <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">{c.percent}%</span>
            </div>
          </li>
        ))}
      </ol>
      {review.otherPercent !== null && <p className="mt-6 text-xs text-muted-foreground tabular-nums">其他類別合計 {review.otherPercent}%</p>}
    </div>
  );
}

function SavedCard({ review }: { review: YearReview }) {
  const { saved, daysRecorded, daysInYear, recordedDays } = review;
  const overspent = saved < 0;
  return (
    <div className="pt-1">
      <Title>{overspent ? "這一年花的比賺的多" : "這一年存下"}</Title>
      <p className={cn("font-hand text-[40px] leading-tight tabular-nums", overspent ? "text-expense" : "text-income")}>{formatTWD(Math.abs(saved))}</p>
      <div className="mt-6 flex items-baseline justify-between gap-3 sm:max-w-sm">
        <p className="font-hand text-[19px] tabular-nums">記了 {daysRecorded} 天</p>
        <p className="text-xs text-muted-foreground tabular-nums">一年 {daysInYear} 天</p>
      </div>
      <div aria-hidden className="mt-2 grid max-w-sm grid-cols-[repeat(26,minmax(0,1fr))] gap-[2px]">
        {recordedDays.map((on, i) => (
          <span key={i} className={cn("aspect-square rounded-[2px]", on ? "bg-primary" : "bg-muted")} />
        ))}
      </div>
    </div>
  );
}

function AlbumCard({ review }: { review: YearReview }) {
  const { year, months } = review;
  return (
    <div className="pt-1">
      <Title>{year} 年的相簿</Title>
      <ol className="mt-3 grid grid-cols-4 gap-x-2 gap-y-2.5 sm:grid-cols-6 sm:gap-x-3">
        {months.map((m, i) => {
          const monthNo = i + 1;
          const empty = isZero(m.expense);
          return (
            <li key={m.month}>
              <Link
                href={`/months/${m.month}`}
                prefetch={false}
                aria-label={empty ? `${monthNo} 月，沒記到支出` : `${monthNo} 月，花了 ${formatTWD(m.expense)}`}
                className={cn(
                  "block rounded-[3px] bg-card p-1 pb-1 ring-1 ring-border shadow-paper transition-transform hover:ring-primary motion-reduce:rotate-0",
                  ALBUM_TILTS[i % ALBUM_TILTS.length],
                )}
              >
                <span
                  className={cn(
                    "grid aspect-[4/3] place-items-center rounded-[2px] px-0.5",
                    empty ? "border border-dashed border-line text-muted-foreground" : getColor(ALBUM_TINTS[i % ALBUM_TINTS.length]).badge,
                  )}
                >
                  <span className="text-[12px] font-bold tabular-nums sm:text-[13px]">{empty ? "沒記到" : formatTWD(m.expense)}</span>
                </span>
                <span className="mt-0.5 block text-center font-hand text-[14px]">{monthNo} 月</span>
              </Link>
            </li>
          );
        })}
      </ol>
      <p className="mt-4 flex flex-wrap gap-x-1 font-hand text-[15px] tabular-nums">
        {albumSummaryParts(review).map((part, i, parts) => (
          <span key={part} className="whitespace-nowrap">
            {part}
            {i < parts.length - 1 && "・"}
          </span>
        ))}
      </p>
      <div className="mt-2 flex items-center justify-between gap-3">
        <SaveImageButton review={review} />
        <p className="font-hand text-[14px] text-muted-foreground">—— 12/31 的你</p>
      </div>
    </div>
  );
}

/**
 * 存成圖片：相簿一出現就先把圖畫好，按下去時才能立刻叫出分享選單（iPhone 只給很短的時間）。
 * 手機選「儲存影像」存進相簿；電腦直接下載 PNG。
 */
function SaveImageButton({ review }: { review: YearReview }) {
  const [file, setFile] = useState<File | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    drawYearAlbum(review)
      .then((drawn) => {
        if (alive) setFile(drawn);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [review]);

  const save = () => {
    if (!file) return;
    void saveImage(file).then((result) => {
      if (result === "downloaded") toast.success(`已下載 ${file.name}`);
    });
  };

  if (failed) {
    return <p className="text-xs text-muted-foreground">圖片做不出來，可以改用截圖</p>;
  }
  return (
    <Button size="sm" onClick={save} disabled={!file}>
      <ImageDown aria-hidden />
      {file ? "存成圖片" : "準備圖片…"}
    </Button>
  );
}
