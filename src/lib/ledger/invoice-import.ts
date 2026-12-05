"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import type { Json } from "@/lib/supabase/database.types";
import { unwrapRows, withNumericAmount } from "./db";
import { invalidateAfter } from "./invalidate";
import type { InboxItem } from "./inbox-model";
import type { CsvInvoice } from "./invoice-csv";

const CHUNK = 100;

function chunks<T>(list: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** 這些發票號碼裡，已經在待確認匣（含已確認、已略過）的有哪些 */
export async function existingInvoiceNos(ledgerId: string, invoiceNos: string[]): Promise<Set<string>> {
  const supabase = createClient();
  const found = new Set<string>();
  for (const part of chunks(invoiceNos)) {
    const rows = unwrapRows(await supabase.from("inbox_items").select("invoice_no").eq("ledger_id", ledgerId).in("invoice_no", part));
    for (const row of rows) if (row.invoice_no) found.add(row.invoice_no);
  }
  return found;
}

/** 一次最多放進幾張（資料庫 add_inbox_invoices 的上限） */
export const MAX_INVOICES_PER_IMPORT = 2000;

export interface InvoiceForInbox {
  invoiceNo: string;
  date: string;
  amount: number;
  merchantName: string | null;
  sellerBan: string | null;
  items: unknown[];
}

/**
 * 發票放進待確認匣：一次 RPC 做完去重、分類建議（自訂規則優先，其次店家記憶）與寫入，全有或全無。
 * 回傳新放進去的項目；已經在待確認匣（含已確認、已略過）或同一批重複的不會出現在結果裡。
 */
export async function addInvoicesToInbox(ledgerId: string, source: "invoice_qr" | "invoice_csv", invoices: InvoiceForInbox[]): Promise<InboxItem[]> {
  const payload = invoices.map((i) => ({
    invoice_no: i.invoiceNo,
    entry_date: i.date,
    amount: i.amount,
    merchant_name: i.merchantName,
    seller_ban: i.sellerBan,
    items: i.items,
  }));
  const rows = unwrapRows(
    await createClient().rpc("add_inbox_invoices", { p_ledger: ledgerId, p_source: source, p_invoices: payload as unknown as Json }),
  );
  return rows.map(withNumericAmount);
}

/** 把載具明細檔的發票放進待確認匣（全有或全無） */
export function useImportInvoices() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ ledgerId, invoices }: { ledgerId: string; invoices: CsvInvoice[] }) => {
      const added = await addInvoicesToInbox(
        ledgerId,
        "invoice_csv",
        invoices.map((i) => ({ invoiceNo: i.invoiceNo, date: i.date, amount: i.total, merchantName: i.merchantName, sellerBan: i.sellerBan, items: i.items })),
      );
      return { added: added.length, duplicates: invoices.length - added.length };
    },
    onSuccess: (_r, { ledgerId }) => invalidateAfter(queryClient, "inboxItem", ledgerId),
  });
}
