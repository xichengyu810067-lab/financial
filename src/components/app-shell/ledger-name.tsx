"use client";

import { useLedger } from "@/lib/ledger/queries";

export function LedgerName() {
  const { data: ledger } = useLedger();
  return <>{ledger?.name ?? ""}</>;
}
