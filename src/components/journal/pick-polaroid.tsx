import { cn } from "cn";
import { getColor } from "@/lib/ledger/colors";
import { formatTWD } from "@/lib/ledger/format";
import type { ReviewPick } from "@/lib/ledger/review-model";

/** 三張拍立得各自的傾斜；減少動態時擺正 */
export const POLAROID_TILTS = ["-rotate-3", "rotate-2", "-rotate-1"] as const;

/**
 * 最大三筆的一張拍立得（月底卡與年度回顧共用）：金額、備註或類別名稱、日期。
 * 字太長依寬度截斷，滑鼠移上去看得到全文；底色是類別顏色的淡色。
 */
export function PickPolaroid({ pick, index }: { pick: ReviewPick; index: number }) {
  return (
    <li className={cn("rounded-[3px] bg-card p-1.5 pb-2 ring-1 ring-border shadow-paper motion-reduce:rotate-0", POLAROID_TILTS[index % POLAROID_TILTS.length])}>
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
  );
}
