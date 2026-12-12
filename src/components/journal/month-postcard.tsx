import Link from "next/link";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { getColor } from "@/lib/ledger/colors";
import { formatTWD } from "@/lib/ledger/format";
import { changeSentence, headlineOf, type MonthReview } from "@/lib/ledger/review-model";

interface MonthPostcardProps {
  review: MonthReview;
  /** 今天這一頁才有：按「收起」 */
  onDismiss?: () => void;
  /** 今天這一頁才有：連到該月章節頁 */
  monthHref?: string;
  className?: string;
}

/** 三張拍立得各自的傾斜；減少動態時擺正 */
const TILTS = ["-rotate-3", "rotate-2", "-rotate-1"] as const;

const TONE_CLASS = { more: "text-expense", less: "text-income", same: "", plain: "", empty: "text-muted-foreground" } as const;

/**
 * 月底回顧卡（里程碑 10，C 明信片版）：寫給自己的一張明信片。
 * 主句講整月比上個月多花或少花，三張拍立得是最大的三筆（不含固定支出），最後一句講變化最大的兩類。
 * 郵票、郵戳、傾斜都只是裝飾（aria-hidden）；多花、少花除了顏色也寫在字裡。
 */
export function MonthPostcard({ review, onDismiss, monthHref, className }: MonthPostcardProps) {
  const [year, monthNo] = review.month.split("-").map(Number);
  const headline = headlineOf(review);
  const sentence = changeSentence(review.changes);
  const detail =
    headline.tone === "more" || headline.tone === "less"
      ? `共花 ${formatTWD(review.total)}，上個月 ${formatTWD(review.previous)}`
      : headline.tone === "same"
        ? `兩個月都花了 ${formatTWD(review.total)}`
        : null;

  return (
    <section aria-label={`${monthNo} 月回顧`} className={cn("rounded-[10px] bg-card p-1.5 ring-1 ring-border shadow-paper", className)}>
      <div className="relative rounded-[6px] border border-line px-5 pt-5 pb-4 sm:px-7 sm:pt-6">
        <div aria-hidden className="pointer-events-none absolute top-4 right-4 sm:top-5 sm:right-6">
          <span className="absolute -top-1 -left-9 size-12 rounded-full border-2 border-muted-foreground/30" />
          <span className="relative grid h-[78px] w-[76px] bg-card p-1 text-center outline-2 outline-primary outline-dashed">
            <span className="grid h-full place-content-center rounded-[2px] bg-accent">
              <span className="font-hand text-[21px] leading-none font-bold whitespace-nowrap text-primary">{monthNo}月</span>
              <span className="mt-1 text-[11px] text-muted-foreground tabular-nums">{year}</span>
            </span>
          </span>
        </div>

        <p className="font-hand text-[19px]">親愛的自己：</p>
        <p className="mt-3 pr-24 font-hand text-[20px] leading-snug sm:text-[22px]">{headline.lead}</p>
        <p className="font-hand text-[28px] leading-tight sm:text-[32px]">
          {headline.verb}
          {headline.amount && <span className={cn("ml-2 tabular-nums", TONE_CLASS[headline.tone])}>{headline.amount}</span>}
        </p>
        {detail && <p className="mt-1 text-xs text-muted-foreground tabular-nums">{detail}</p>}

        {review.top.length > 0 && (
          <>
            <p className="mt-5 text-xs text-muted-foreground">錢主要花在</p>
            <ol className="mt-2 grid grid-cols-3 gap-2.5 sm:max-w-md sm:gap-4">
              {review.top.map((pick, i) => (
                <li key={pick.id} className={cn("rounded-[3px] bg-card p-1.5 pb-2 ring-1 ring-border shadow-paper motion-reduce:rotate-0", TILTS[i])}>
                  <div className={cn("grid aspect-[5/4] place-items-center rounded-[2px] px-1", getColor(pick.color).badge)}>
                    <span className="text-[16px] font-bold tabular-nums sm:text-[19px]">{formatTWD(pick.amount)}</span>
                  </div>
                  <p className="mt-1.5 truncate text-center font-hand text-[15px]" title={pick.label}>
                    {pick.label}
                  </p>
                  <p className="text-center text-[11px] text-muted-foreground tabular-nums">
                    {Number(pick.date.slice(5, 7))}/{Number(pick.date.slice(8, 10))}
                  </p>
                </li>
              ))}
            </ol>
          </>
        )}

        {sentence && <p className="mt-5 font-hand text-[17px] leading-relaxed">{sentence}</p>}

        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
          {onDismiss && (
            <Button variant="ghost" size="sm" onClick={onDismiss} className="-ml-2 text-muted-foreground">
              收起
            </Button>
          )}
          {monthHref && (
            <Link href={monthHref} className="text-sm font-bold text-primary underline-offset-4 hover:underline">
              看 {monthNo} 月章節頁 →
            </Link>
          )}
          <p className="ml-auto font-hand text-[15px] text-muted-foreground">—— {review.signDay} 的你</p>
        </div>
      </div>
    </section>
  );
}
