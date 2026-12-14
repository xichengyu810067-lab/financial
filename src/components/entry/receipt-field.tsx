"use client";

import { useId, useRef, useState } from "react";
import { Camera, ImageOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { todayISO } from "@/lib/ledger/format";
import { isReceiptExpired, receiptKeepLabel, type ReceiptChange } from "@/lib/ledger/receipt-model";
import { ImagePrepError, prepareReceipt, useReceiptUrl } from "@/lib/ledger/receipts";

interface ReceiptFieldProps {
  /** 這筆原本的照片（編輯時）；新增、複製時是 null */
  existingPath: string | null;
  change: ReceiptChange | undefined;
  onChange: (change: ReceiptChange | undefined) => void;
  /** 交易日期，算保存期限 */
  entryDate: string;
}

/**
 * 報稅區塊裡的「收據照片」（里程碑 11 PR C）：拍照或從相簿選，一筆最多一張，可以換或刪。
 * 選好的照片先在瀏覽器壓好，按儲存時才上傳（要有交易 id 才知道放哪裡）。
 */
export function ReceiptField({ existingPath, change, onChange, entryDate }: ReceiptFieldProps) {
  const labelId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string>();
  const [viewing, setViewing] = useState(false);
  // 換掉或拿掉了就不再顯示原本那張
  const shownPath = change ? null : existingPath;
  const { data: signedUrl, isError } = useReceiptUrl(shownPath);
  const src = change?.action === "set" ? (change.previewUrl ?? null) : (signedUrl ?? null);
  const hasPhoto = change?.action === "set" || Boolean(shownPath);
  const expired = isReceiptExpired(entryDate, todayISO());

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(undefined);
    setPreparing(true);
    try {
      const blob = await prepareReceipt(file);
      if (change?.action === "set" && change.previewUrl) URL.revokeObjectURL(change.previewUrl);
      onChange({ action: "set", blob, previewUrl: URL.createObjectURL(blob) });
    } catch (err) {
      setError(err instanceof ImagePrepError ? err.message : "這張照片處理失敗，請再試一次");
    } finally {
      setPreparing(false);
    }
  };

  const remove = () => {
    if (change?.action === "set" && change.previewUrl) URL.revokeObjectURL(change.previewUrl);
    onChange(existingPath ? { action: "remove" } : undefined);
  };

  const chooseButton = (label: string) => (
    <Button type="button" variant="outline" className="h-11" disabled={preparing} onClick={() => inputRef.current?.click()}>
      <Camera aria-hidden />
      {preparing ? "處理中…" : label}
    </Button>
  );

  return (
    <div className="grid gap-2" role="group" aria-labelledby={labelId}>
      <p id={labelId} className="text-sm font-medium">
        收據照片
      </p>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="選收據照片"
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {hasPhoto ? (
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-lg border border-line bg-muted text-xs text-muted-foreground"
            aria-label="看收據照片大圖"
            disabled={!src}
            onClick={() => setViewing(true)}
          >
            {src ? (
              // 私人 bucket 的簽名網址或本機預覽，不經過 next/image
              // eslint-disable-next-line @next/next/no-img-element
              <img src={src} alt="收據照片" className="size-full object-cover" />
            ) : isError ? (
              <ImageOff className="size-5" aria-label="照片載入失敗" />
            ) : (
              "載入中…"
            )}
          </button>
          <div className="flex flex-wrap gap-2">
            {chooseButton("換一張")}
            <Button type="button" variant="ghost" className="h-11 text-destructive" disabled={preparing} onClick={remove}>
              刪掉照片
            </Button>
          </div>
        </div>
      ) : change?.action === "remove" ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>照片會在儲存後刪掉。</span>
          <Button type="button" variant="ghost" size="sm" className="h-11" onClick={() => onChange(undefined)}>
            復原
          </Button>
        </div>
      ) : expired ? (
        <p className="text-xs text-muted-foreground">這一筆已經過了 5 年的保存期限，不用再留照片。</p>
      ) : (
        <div>{chooseButton("拍照或選照片")}</div>
      )}

      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {hasPhoto && !expired && (
        <p className="text-xs text-muted-foreground">
          {change?.action === "set" ? "按儲存後才會放上去。" : ""}
          {receiptKeepLabel(entryDate)}
        </p>
      )}

      <Dialog open={viewing} onOpenChange={setViewing}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>收據照片</DialogTitle>
            <DialogDescription>{receiptKeepLabel(entryDate)}</DialogDescription>
          </DialogHeader>
          {src && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt="收據照片大圖" className="max-h-[70vh] w-full rounded-lg object-contain" />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
