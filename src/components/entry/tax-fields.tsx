"use client";

import { useState } from "react";
import { ReceiptText } from "lucide-react";
import { Field } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useTaxPeople } from "@/lib/ledger/tax";
import {
  categoryTaxKind,
  isTaxKind,
  isTaxOverride,
  SELF_LABEL,
  TAX_KIND_LABELS,
  TAX_KINDS,
  TAX_RELATION_LABELS,
  type TaxOverride,
} from "@/lib/ledger/tax-model";
import type { ReceiptChange } from "@/lib/ledger/receipt-model";
import type { Account } from "@/lib/ledger/types";
import { ReceiptField } from "./receipt-field";

/** 表單上的報稅選擇：kind 為 null＝跟類別；personId 為 null＝本人 */
export interface TaxChoice {
  kind: TaxOverride | null;
  personId: string | null;
}

const FOLLOW = "follow";
const SELF = "self";

interface TaxFieldsProps {
  ledgerId: string;
  categoryId: string;
  accountsById: Map<string, Account>;
  value: TaxChoice;
  onChange: (value: TaxChoice) => void;
  /** 收據照片（PR C）：原本的照片、表單上的變更、交易日期 */
  receipt: {
    existingPath: string | null;
    change: ReceiptChange | undefined;
    onChange: (change: ReceiptChange | undefined) => void;
    entryDate: string;
  };
}

/**
 * 記一筆表單的「報稅」區塊（里程碑 11）：類別有報稅項目、這筆改過，或按了「算進報稅」才出現。
 * 可以改項目（跟類別／某一項／不算）和是誰的（本人、配偶、家人）；算進報稅的話還可以放一張收據照片。
 */
export function TaxFields({ ledgerId, categoryId, accountsById, value, onChange, receipt }: TaxFieldsProps) {
  const { data: people } = useTaxPeople(ledgerId);
  const [opened, setOpened] = useState(false);
  const categoryTax = categoryTaxKind(categoryId, accountsById);
  const changed = value.kind !== null || value.personId !== null;

  if (!categoryTax && !opened && !changed && !receipt.existingPath) {
    return (
      <div>
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setOpened(true)}>
          <ReceiptText aria-hidden />
          算進報稅
        </Button>
      </div>
    );
  }

  const effective = value.kind === "none" ? null : isTaxKind(value.kind) ? value.kind : categoryTax;
  const kindItems = [
    { value: FOLLOW, label: categoryTax ? `跟類別（${TAX_KIND_LABELS[categoryTax]}）` : "跟類別（不算）" },
    ...TAX_KINDS.map((k) => ({ value: k, label: TAX_KIND_LABELS[k] })),
    { value: "none", label: "不算" },
  ];
  const personItems = [
    { value: SELF, label: SELF_LABEL },
    ...(people ?? []).map((p) => ({ value: p.id, label: `${p.name}（${TAX_RELATION_LABELS[p.relation]}）` })),
  ];
  // 對象還沒載入時，先放一個佔位，免得選單顯示一串 id
  if (value.personId && !personItems.some((item) => item.value === value.personId)) {
    personItems.push({ value: value.personId, label: "載入中…" });
  }

  return (
    <fieldset className="grid gap-3 rounded-xl border border-dashed border-line px-3 pt-1 pb-3">
      <legend className="px-1 text-sm font-bold">報稅</legend>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {effective ? `這筆會算進「${TAX_KIND_LABELS[effective]}」` : "這筆不算進報稅"}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="項目" htmlFor="entry-tax-kind">
          <Select
            value={value.kind ?? FOLLOW}
            items={kindItems}
            onValueChange={(v) => onChange({ ...value, kind: isTaxOverride(v) ? v : null })}
          >
            <SelectTrigger id="entry-tax-kind" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {kindItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="是誰的" htmlFor="entry-tax-person" hint={people && people.length === 0 ? "配偶、家人可以到設定頁新增" : undefined}>
          <Select
            value={value.personId ?? SELF}
            items={personItems}
            onValueChange={(v) => onChange({ ...value, personId: v === SELF || typeof v !== "string" ? null : v })}
          >
            <SelectTrigger id="entry-tax-person" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {personItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      {/* 照片只有算進報稅時才需要；原本有照片的話一直顯示，才能刪掉 */}
      {(effective || receipt.existingPath) && (
        <ReceiptField existingPath={receipt.existingPath} change={receipt.change} onChange={receipt.onChange} entryDate={receipt.entryDate} />
      )}
    </fieldset>
  );
}
