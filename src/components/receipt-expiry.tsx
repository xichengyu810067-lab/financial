"use client";

import { useLedger } from "@/lib/ledger/queries";
import { useReceiptExpiry } from "@/lib/ledger/receipts";

/** 打開平台時（每天最多一次）刪掉過了保存期限的收據照片（里程碑 11 PR C）；不顯示任何東西 */
export function ReceiptExpiry() {
  const { data: ledger } = useLedger();
  useReceiptExpiry(ledger?.id);
  return null;
}
