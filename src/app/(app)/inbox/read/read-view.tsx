"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Camera, ImagePlus, Loader2, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ImagePrepError, prepareImage } from "@/lib/ai/image-prep";
import { findDuplicates, readOneScreenshot, ReadRequestError, useAddAiItems, type OneImageResult } from "@/lib/ai/read-client";
import { AI_READ_LIMITS, mergeCandidates, type ScreenshotKind } from "@/lib/ai/read-model";
import { blockedReason, chosenRows, initialRows, rowProblem, type ReviewRow } from "@/lib/ai/review-model";
import { throwIfFailed } from "@/lib/ledger/db";
import { translateDbError } from "@/lib/ledger/errors";
import { formatTWD } from "@/lib/ledger/format";
import { useLedger } from "@/lib/ledger/queries";

const CONSENT_KEY = "ai-read-consent-v1";

const KIND_LABELS: Record<ScreenshotKind, string> = {
  invoice_list: "發票列表",
  card_app: "刷卡紀錄",
  receipt: "收據",
  other: "其他",
};

interface Picked {
  id: string;
  blob: Blob;
  url: string;
}

type ImageStatus = { state: "reading" } | { state: "done"; result: OneImageResult } | { state: "error"; message: string };

type Phase = "pick" | "reading" | "review";

function readConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * 讀截圖（里程碑 9 PR B）：選最多 5 張截圖 → 每張各請 AI 讀一次、一張張顯示進度 →
 * 勾選頁（日期、店名、金額可以改；可能重複的預設不勾、已在待確認匣與退款不能勾）→ 放進待確認匣。
 */
export function ReadView() {
  const ledgerQuery = useLedger();
  const { data: ledger } = ledgerQuery;
  const router = useRouter();
  const addItems = useAddAiItems();

  const [consented, setConsented] = useState(readConsent);
  const [phase, setPhase] = useState<Phase>("pick");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [statuses, setStatuses] = useState<ImageStatus[]>([]);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [dupCheckFailed, setDupCheckFailed] = useState(false);
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pickedRef = useRef<Picked[]>([]);
  useEffect(() => {
    pickedRef.current = picked;
  }, [picked]);

  // 離開頁面：停止還在跑的讀取、釋放縮圖網址（截圖只在這個分頁的記憶體裡）
  useEffect(
    () => () => {
      abortRef.current?.abort();
      for (const p of pickedRef.current) URL.revokeObjectURL(p.url);
    },
    [],
  );

  const addFiles = useCallback(async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/") || f.type === "");
    if (images.length === 0) return;
    const room = AI_READ_LIMITS.maxImages - pickedRef.current.length;
    if (room <= 0) return toast.warning(`一次最多 ${AI_READ_LIMITS.maxImages} 張`);
    if (images.length > room) toast.warning(`一次最多 ${AI_READ_LIMITS.maxImages} 張，只加了前 ${room} 張`);
    const take = images.slice(0, room);
    setPreparing((n) => n + take.length);
    for (const file of take) {
      try {
        const blob = await prepareImage(file);
        const item = { id: crypto.randomUUID(), blob, url: URL.createObjectURL(blob) };
        setPicked((list) => (list.length >= AI_READ_LIMITS.maxImages ? list : [...list, item]));
      } catch (err) {
        toast.error(err instanceof ImagePrepError ? err.message : "這張圖打不開，請換一張");
      } finally {
        setPreparing((n) => n - 1);
      }
    }
  }, []);

  // 電腦上可以直接貼上剪貼簿裡的截圖
  useEffect(() => {
    if (!consented || phase !== "pick") return;
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (files.length === 0) return;
      e.preventDefault();
      void addFiles(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [addFiles, consented, phase]);

  const remove = (id: string) =>
    setPicked((list) => {
      const gone = list.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return list.filter((p) => p.id !== id);
    });

  const startOver = () => {
    abortRef.current?.abort();
    for (const p of picked) URL.revokeObjectURL(p.url);
    setPicked([]);
    setStatuses([]);
    setRows([]);
    setDupCheckFailed(false);
    setPhase("pick");
  };

  const read = async () => {
    if (!ledger || picked.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase("reading");
    setStatuses(picked.map(() => ({ state: "reading" })));
    const results = await Promise.all(
      picked.map(async (p, index) => {
        try {
          const result = await readOneScreenshot(p.blob, index, controller.signal);
          setStatuses((list) => list.map((s, i) => (i === index ? { state: "done", result } : s)));
          return result;
        } catch (err) {
          if (controller.signal.aborted) return null;
          const message = err instanceof ReadRequestError ? err.message : "讀取失敗，請稍後再試";
          setStatuses((list) => list.map((s, i) => (i === index ? { state: "error", message } : s)));
          return null;
        }
      }),
    );
    if (controller.signal.aborted) return;

    const merged = mergeCandidates(results.map((r) => r?.candidates ?? []));
    let duplicates = new Map<number, "in_inbox" | "possible">();
    let failed = false;
    try {
      duplicates = await findDuplicates(ledger.id, merged);
    } catch {
      failed = true;
    }
    if (controller.signal.aborted) return;
    const next = initialRows(merged, duplicates);
    // 查不到有沒有重複：全部先不勾，讓使用者自己看
    setRows(failed ? next.map((r) => ({ ...r, checked: false })) : next);
    setDupCheckFailed(failed);
    setPhase("review");
  };

  const update = (key: string, patch: Partial<Pick<ReviewRow, "checked" | "date" | "merchant" | "amount">>) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const chosen = chosenRows(rows);
  const invalid = chosen.some((r) => rowProblem(r) !== null);

  const submit = async () => {
    if (!ledger || chosen.length === 0 || invalid) return;
    try {
      const { added, skipped } = await addItems.mutateAsync({ ledgerId: ledger.id, rows });
      toast.success(skipped > 0 ? `已放進待確認匣 ${added} 筆（${skipped} 筆發票已經在了，略過）` : `已放進待確認匣 ${added} 筆`);
      router.push("/inbox");
    } catch (err) {
      toast.error(translateDbError(err));
    }
  };

  throwIfFailed(ledgerQuery);
  if (!ledger) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-48 w-full rounded-[18px]" />
      </div>
    );
  }

  const header = (
    <PageHeader
      title="讀截圖"
      description="發票列表、刷卡紀錄或收據的截圖，交給 AI 讀出每一筆消費；你勾選、修改後才放進待確認匣。"
      actions={
        <Link href="/inbox" className={buttonVariants({ variant: "outline", size: "sm" })}>
          回待確認匣
        </Link>
      }
    />
  );

  if (!consented) {
    return (
      <>
        {header}
        <Card className="max-w-xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-primary" aria-hidden />
              第一次使用前請看一下
            </CardTitle>
            <CardDescription>截圖會離開這台裝置，請不要放進身分證號、卡號全碼這類資料。</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid list-disc gap-2 pl-5 text-sm">
              <li>截圖會經過我們的伺服器，送到 Anthropic（Claude 的開發公司）讀取。</li>
              <li>Anthropic 會在 30 天內刪除，不拿來訓練模型；被他們的安全系統標記的內容可能保留較久。</li>
              <li>我們不存截圖：不放資料庫、不放雲端空間，只記錄讀了幾張、用了多少額度。</li>
              <li>讀出來的消費要你勾選才會放進待確認匣，不會直接記進帳本。</li>
            </ul>
          </CardContent>
          <CardFooter>
            <Button
              onClick={() => {
                try {
                  localStorage.setItem(CONSENT_KEY, "1");
                } catch {
                  // 無痕模式寫不進去：這次照樣可以用，下次再問一次
                }
                setConsented(true);
              }}
            >
              知道了，開始讀截圖
            </Button>
          </CardFooter>
        </Card>
      </>
    );
  }

  return (
    <>
      {header}

      {phase === "pick" && (
        <section aria-label="選截圖" className="grid gap-4">
          <input
            ref={galleryRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            aria-label="從相簿選截圖"
            onChange={(e) => {
              void addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            aria-label="拍收據"
            onChange={(e) => {
              void addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={picked.length >= AI_READ_LIMITS.maxImages} onClick={() => galleryRef.current?.click()}>
              <ImagePlus className="size-4" aria-hidden />
              從相簿選
            </Button>
            <Button variant="outline" disabled={picked.length >= AI_READ_LIMITS.maxImages} onClick={() => cameraRef.current?.click()}>
              <Camera className="size-4" aria-hidden />
              拍收據
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            一次最多 {AI_READ_LIMITS.maxImages} 張；長清單可以分段截，重疊的部分會自動合併。電腦上也可以直接貼上（Ctrl＋V）。
          </p>

          {(picked.length > 0 || preparing > 0) && (
            <ul aria-label="選好的截圖" className="flex flex-wrap gap-3">
              {picked.map((p, i) => (
                <li key={p.id} className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element -- 本機的 blob 網址，不經過 next/image */}
                  <img src={p.url} alt={`截圖 ${i + 1}`} className="h-36 w-24 rounded-lg object-cover object-top ring-1 ring-border" />
                  <button
                    type="button"
                    onClick={() => remove(p.id)}
                    aria-label={`拿掉截圖 ${i + 1}`}
                    className="absolute -top-2 -right-2 grid size-7 place-items-center rounded-full bg-foreground text-background shadow"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
              {Array.from({ length: preparing }, (_, i) => (
                <li key={`prep-${i}`} className="grid h-36 w-24 place-items-center rounded-lg bg-muted text-xs text-muted-foreground">
                  準備中…
                </li>
              ))}
            </ul>
          )}

          <Button className="justify-self-start" disabled={picked.length === 0 || preparing > 0} onClick={() => void read()}>
            {picked.length === 0 ? "開始讀取" : `開始讀取（${picked.length} 張）`}
          </Button>
        </section>
      )}

      {phase !== "pick" && <ReadProgress picked={picked} statuses={statuses} />}

      {phase === "review" && (
        <section aria-label="讀到的消費" className="mt-6 grid gap-3">
          {rows.length === 0 ? (
            <Card>
              <CardContent className="grid justify-items-center gap-3 py-8 text-center">
                <p>這幾張截圖沒有讀到消費。</p>
                <Button variant="outline" onClick={startOver}>
                  重新選截圖
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-hand text-[22px] font-bold">讀到 {rows.length} 筆</h2>
                <p className="text-sm text-muted-foreground">可能重複的預設不勾；日期、店名、金額可以直接改。</p>
              </div>
              {dupCheckFailed && (
                <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
                  查不到這些消費有沒有記過，先全部不勾，請自己確認後再勾。
                </p>
              )}
              <ul className="grid gap-2">
                {rows.map((row) => (
                  <ReviewItem key={row.key} row={row} onChange={(patch) => update(row.key, patch)} />
                ))}
              </ul>
              <div className="sticky bottom-24 z-10 flex flex-wrap items-center gap-2 rounded-xl bg-card/95 px-4 py-3 shadow-md ring-1 ring-border backdrop-blur md:bottom-4">
                <Button variant="ghost" onClick={startOver} disabled={addItems.isPending}>
                  重新選截圖
                </Button>
                <Button className="ml-auto" disabled={chosen.length === 0 || invalid || addItems.isPending} onClick={() => void submit()}>
                  {addItems.isPending ? "放進去中…" : `放進待確認匣（${chosen.length} 筆）`}
                </Button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

function ReadProgress({ picked, statuses }: { picked: Picked[]; statuses: ImageStatus[] }) {
  const dropped = statuses.reduce((n, s) => n + (s.state === "done" ? s.result.dropped : 0), 0);
  return (
    <section aria-label="讀取進度" className="grid gap-2">
      <ul className="grid gap-2">
        {picked.map((p, i) => {
          const status = statuses[i] ?? { state: "reading" };
          return (
            <li key={p.id} className="flex items-center gap-3 rounded-[14px] bg-card px-3 py-2 ring-1 ring-border">
              {/* eslint-disable-next-line @next/next/no-img-element -- 本機的 blob 網址，不經過 next/image */}
              <img src={p.url} alt="" className="h-14 w-10 shrink-0 rounded object-cover object-top" />
              <span className="font-bold">截圖 {i + 1}</span>
              <span className={cn("ml-auto text-right text-sm", status.state === "error" ? "text-destructive" : "text-muted-foreground")}>
                {status.state === "reading" && (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    讀取中…
                  </span>
                )}
                {status.state === "error" && status.message}
                {status.state === "done" &&
                  (status.result.image.problem ? (
                    <span className="text-destructive">{status.result.image.problem}</span>
                  ) : (
                    `${KIND_LABELS[status.result.image.kind]}・讀到 ${status.result.candidates.length} 筆`
                  ))}
              </span>
            </li>
          );
        })}
      </ul>
      {dropped > 0 && <p className="text-sm text-muted-foreground">有 {dropped} 筆日期或金額讀不清楚，沒有列出來。</p>}
    </section>
  );
}

function ReviewItem({ row, onChange }: { row: ReviewRow; onChange: (patch: Partial<Pick<ReviewRow, "checked" | "date" | "merchant" | "amount">>) => void }) {
  const c = row.candidate;
  const blocked = blockedReason(row);
  const problem = row.checked && !blocked ? rowProblem(row) : null;
  const label = `${c.date.slice(5).replace("-", "/")} ${c.merchantName ?? "沒有店名"} ${formatTWD(c.amount)}`;

  return (
    <li className={cn("grid gap-2 rounded-[14px] bg-card px-4 py-3 ring-1 ring-border", blocked && "opacity-70")}>
      <div className="flex items-start gap-3">
        <Checkbox
          className="mt-2.5"
          checked={row.checked && !blocked}
          disabled={Boolean(blocked)}
          onCheckedChange={(on) => onChange({ checked: Boolean(on) })}
          aria-label={`選取 ${label}`}
        />
        <div className="grid min-w-0 flex-1 gap-2">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,8rem)] gap-2">
            <Input type="date" value={row.date} disabled={Boolean(blocked)} onChange={(e) => onChange({ date: e.target.value })} aria-label={`${label} 的日期`} aria-invalid={problem === "日期不對" || undefined} />
            <Input
              inputMode="decimal"
              value={row.amount}
              disabled={Boolean(blocked)}
              onChange={(e) => onChange({ amount: e.target.value })}
              aria-label={`${label} 的金額`}
              aria-invalid={(problem !== null && problem.startsWith("金額")) || undefined}
              className="text-right tabular-nums"
            />
          </div>
          <Input value={row.merchant} placeholder="店名" disabled={Boolean(blocked)} onChange={(e) => onChange({ merchant: e.target.value })} aria-label={`${label} 的店名`} maxLength={200} />
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {row.duplicate === "possible" && <Badge className="bg-warning/15 text-warning">可能重複</Badge>}
            {row.duplicate === "in_inbox" && <Badge variant="secondary">已在待確認匣</Badge>}
            {c.direction === "refund" && <Badge variant="destructive">退款</Badge>}
            {c.direction === "income" && <Badge variant="destructive">收入</Badge>}
            <span>截圖 {c.image + 1}</span>
            {c.invoiceNo && <span>・發票 {c.invoiceNo}</span>}
            {blocked && <span>・{blocked}</span>}
          </div>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          {c.lines.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">品項 {c.lines.length} 項</summary>
              <ul className="mt-1 grid gap-0.5 pl-4">
                {c.lines.map((l, i) => (
                  <li key={i} className="flex justify-between gap-3">
                    <span className="min-w-0 truncate">
                      {l.name}
                      {l.qty !== 1 && ` ×${l.qty}`}
                    </span>
                    <span className="tabular-nums">{formatTWD(l.price * l.qty)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>
    </li>
  );
}
