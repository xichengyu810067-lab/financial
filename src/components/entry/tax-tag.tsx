import { TAX_KIND_LABELS, type TaxKind } from "@/lib/ledger/tax-model";

/** 交易列上的小標籤：這筆算進報稅（里程碑 11）；滑過去看是哪一項 */
export function TaxTag({ kind }: { kind: TaxKind }) {
  return (
    <span
      title={`報稅：${TAX_KIND_LABELS[kind]}`}
      className="shrink-0 rounded-full border border-line px-1.5 py-px text-[10px] leading-4 font-bold text-muted-foreground"
    >
      報稅
    </span>
  );
}
