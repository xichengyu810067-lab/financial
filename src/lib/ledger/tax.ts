"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { fetchAllRows, unwrap } from "./db";
import { invalidateAfter } from "./invalidate";
import { keys } from "./keys";
import { isTaxOverride, sortTaxPeople, type EntryTax, type TaxPerson, type TaxRelation } from "./tax-model";

/** 報稅對象（配偶、家人；本人不存列），配偶排第一 */
export function useTaxPeople(ledgerId: string | undefined) {
  return useQuery({
    queryKey: keys.taxPeople(ledgerId ?? ""),
    enabled: Boolean(ledgerId),
    queryFn: async (): Promise<TaxPerson[]> => {
      const supabase = createClient();
      const rows = unwrap(
        await supabase.from("tax_people").select("id, name, relation, sort_order").eq("ledger_id", ledgerId!).order("sort_order").order("created_at"),
      );
      return sortTaxPeople(
        (rows ?? []).map((r) => ({ id: r.id, name: r.name, relation: r.relation === "spouse" ? "spouse" : "family", sort_order: r.sort_order }) satisfies TaxPerson),
      );
    },
  });
}

export function useSaveTaxPerson() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id?: string; ledgerId: string; name: string; relation: TaxRelation; sortOrder?: number }) => {
      const supabase = createClient();
      const name = input.name.trim();
      if (input.id) {
        unwrap(await supabase.from("tax_people").update({ name }).eq("id", input.id));
      } else {
        unwrap(
          await supabase.from("tax_people").insert({ ledger_id: input.ledgerId, name, relation: input.relation, sort_order: input.sortOrder ?? 0 }),
        );
      }
    },
    onSuccess: (_r, input) => invalidateAfter(queryClient, "taxPerson", input.ledgerId),
  });
}

export function useDeleteTaxPerson() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string; ledgerId: string }) => {
      const supabase = createClient();
      unwrap(await supabase.from("tax_people").delete().eq("id", input.id));
    },
    onSuccess: (_r, input) => invalidateAfter(queryClient, "taxPerson", input.ledgerId),
  });
}

/** 單筆改過的報稅設定，用交易 id 查（只有改過的才有列，量不大） */
export function useEntryTaxes(ledgerId: string | undefined) {
  return useQuery({
    queryKey: keys.entries.tax(ledgerId ?? ""),
    enabled: Boolean(ledgerId),
    queryFn: async (): Promise<Map<string, EntryTax>> => {
      const supabase = createClient();
      const rows = await fetchAllRows((from, to) =>
        supabase.from("entry_tax").select("entry_id, kind, person_id, receipt_path").eq("ledger_id", ledgerId!).order("entry_id").range(from, to),
      );
      return new Map(
        rows.map((r) => [r.entry_id, {
            entry_id: r.entry_id,
            kind: isTaxOverride(r.kind) ? r.kind : null,
            person_id: r.person_id,
            receipt_path: r.receipt_path,
          }] as const),
      );
    },
  });
}
