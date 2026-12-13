"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { translateDbError } from "@/lib/ledger/errors";
import { useUpdateProfile } from "@/lib/ledger/queries";
import type { Profile } from "@/lib/ledger/types";
import {
  cardOrderToSave,
  isDefaultCardOrder,
  moveCard,
  savedCardOrder,
  YEAR_CARD_LABELS,
  YEAR_REVIEW_CARDS,
  type YearCardKey,
} from "@/lib/ledger/year-review-model";

/** 每張卡在講什麼，讓使用者排順序時知道 */
const CARD_HINTS: Record<YearCardKey, string> = {
  total: "全年花了多少",
  top: "單筆最貴的三筆",
  categories: "花最多的三個類別",
  saved: "存下多少、記了幾天",
  album: "每個月一張拍立得",
};

type SaveStatus = "idle" | "saving" | "saved" | "error";
const STATUS_TEXT: Record<SaveStatus, string> = {
  idle: "每按一下就存，不用另外按儲存。",
  saving: "儲存中…",
  saved: "已儲存",
  error: "沒有存成功，已改回上次存的順序",
};

/**
 * 年度回顧五張卡的順序（里程碑 12 PR C）：存在帳號，所以換裝置也一樣。
 * 每按一下就存；連按時一個一個依序存，免得較早送出的請求比較晚到、蓋掉新的順序。
 */
export function YearReviewOrderCard({ profile }: { profile: Profile }) {
  const update = useUpdateProfile();
  const [order, setOrder] = useState<YearCardKey[]>(() => savedCardOrder(profile.year_review_order));
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [moved, setMoved] = useState<string | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const lastSaved = useRef(profile.year_review_order);
  const listRef = useRef<HTMLOListElement>(null);
  const focusAfterMove = useRef<string | null>(null);

  // 換位置後 React 會搬動那一列，焦點可能掉到頁面上；放回同一個按鈕（到頂或到底停用了就換另一個）
  useEffect(() => {
    const target = focusAfterMove.current;
    focusAfterMove.current = null;
    if (!target || !listRef.current) return;
    const [key, dir] = target.split(":");
    const same = listRef.current.querySelector<HTMLButtonElement>(`[data-move="${key}:${dir}"]`);
    const other = listRef.current.querySelector<HTMLButtonElement>(`[data-move="${key}:${dir === "up" ? "down" : "up"}"]`);
    (same && !same.disabled ? same : other)?.focus();
  }, [order]);

  const save = (next: YearCardKey[]) => {
    setOrder(next);
    setStatus("saving");
    pending.current += 1;
    const value = cardOrderToSave(next);
    queue.current = queue.current.then(() =>
      update.mutateAsync({ id: profile.id, year_review_order: value }).then(
        () => {
          lastSaved.current = value;
          pending.current -= 1;
          if (pending.current === 0) setStatus("saved");
        },
        (err) => {
          pending.current -= 1;
          toast.error(translateDbError(err));
          if (pending.current === 0) {
            setOrder(savedCardOrder(lastSaved.current));
            setStatus("error");
          }
        },
      ),
    );
  };

  const move = (key: YearCardKey, direction: -1 | 1) => {
    const next = moveCard(order, key, direction);
    focusAfterMove.current = `${key}:${direction < 0 ? "up" : "down"}`;
    setMoved(`「${YEAR_CARD_LABELS[key]}」現在是第 ${next.indexOf(key) + 1} 張`);
    save(next);
  };

  const reset = () => {
    focusAfterMove.current = `${YEAR_REVIEW_CARDS[0]}:down`;
    setMoved("已恢復預設順序");
    save([...YEAR_REVIEW_CARDS]);
  };

  return (
    <Card id="year-review">
      <CardHeader>
        <CardTitle>年度回顧的順序</CardTitle>
        <CardDescription>每年 1/1～1/7 在今天這一頁、在報表頁選「年」看去年時，會一張一張翻。順序存在帳號，換裝置也一樣。</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 pt-4 sm:grid-cols-[1fr_11rem] sm:items-start">
        <FirstCardPreview order={order} />
        <ol ref={listRef} aria-label="年度回顧的順序" className="grid gap-2 sm:order-first">
          {order.map((key, i) => (
            <li key={key} className="flex items-center gap-3 rounded-xl border bg-card py-1.5 pr-1.5 pl-3">
              <span
                aria-hidden
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-bold tabular-nums",
                  i === 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                )}
              >
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-hand text-[17px] leading-tight">{YEAR_CARD_LABELS[key]}</p>
                <p className="text-xs text-muted-foreground">{CARD_HINTS[key]}</p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                data-move={`${key}:up`}
                aria-label={`把「${YEAR_CARD_LABELS[key]}」往上移`}
                disabled={i === 0}
                onClick={() => move(key, -1)}
              >
                <ChevronUp aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                data-move={`${key}:down`}
                aria-label={`把「${YEAR_CARD_LABELS[key]}」往下移`}
                disabled={i === order.length - 1}
                onClick={() => move(key, 1)}
              >
                <ChevronDown aria-hidden />
              </Button>
            </li>
          ))}
        </ol>
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-2">
        <p className="text-xs text-muted-foreground" role="status">
          {moved && status !== "idle" && status !== "error" ? `${moved}・${STATUS_TEXT[status]}` : STATUS_TEXT[status]}
        </p>
        <Button type="button" variant="outline" disabled={isDefaultCardOrder(order)} onClick={reset}>
          恢復預設順序
        </Button>
      </CardFooter>
    </Card>
  );
}

/** 小預覽：打開年度回顧時先看到哪一張，進度條也照順序 */
function FirstCardPreview({ order }: { order: YearCardKey[] }) {
  return (
    <div className="rounded-[10px] bg-paper p-3 shadow-paper ring-1 ring-border">
      <div className="flex gap-1" aria-hidden>
        {order.map((key, i) => (
          <span key={key} className={cn("h-1 flex-1 rounded-full", i === 0 ? "bg-primary" : "bg-line")} />
        ))}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        打開時先看到：
        <span className="mt-0.5 block font-hand text-lg text-foreground">{YEAR_CARD_LABELS[order[0]]}</span>
      </p>
    </div>
  );
}
