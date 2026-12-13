"use client";

import { useRef, useState } from "react";
import { ArrowLeftRight, Trash } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Field, FormError } from "@/components/form-field";
import { useFeedback } from "@/components/journal/animations/feedback-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { evaluateAmount } from "@/lib/ledger/amount-expr";
import { useCategoryStats } from "@/lib/ledger/days";
import { linesForEntry, useDeleteEntries, useSaveEntry, type Entry, type SimpleKind } from "@/lib/ledger/entries";
import { translateDbError } from "@/lib/ledger/errors";
import { feedbackForSave } from "@/lib/ledger/feedback";
import { goalReachedBySave } from "@/lib/ledger/goal-model";
import { useGoalStatuses } from "@/lib/ledger/goals";
import { todayISO, yesterdayISO } from "@/lib/ledger/format";
import type { Line } from "@/lib/ledger/posting";
import { readLastAccounts, writeLastAccounts } from "@/lib/ledger/preferences";
import { useEntryTaxes } from "@/lib/ledger/tax";
import type { ReceiptChange } from "@/lib/ledger/receipt-model";
import { effectiveTaxKind, type TaxOverride } from "@/lib/ledger/tax-model";
import { isBalanceAccount, type Account, type AccountBalance, type Ledger } from "@/lib/ledger/types";
import { AccountSelect } from "./account-select";
import { AmountInput } from "./amount-input";
import { CategorySelect } from "./category-select";
import { PostingPreview } from "./posting-preview";
import { TaxFields, type TaxChoice } from "./tax-fields";

interface EntryFormProps {
  ledger: Ledger;
  accounts: Account[];
  balances?: Map<string, AccountBalance>;
  mode: "new" | "edit" | "copy";
  entry?: Entry;
  onDone: () => void;
}

interface FormState {
  kind: SimpleKind;
  amount: string;
  date: string;
  fromAccountId: string;
  toAccountId: string;
  categoryId: string;
  memo: string;
}

const KINDS: { value: SimpleKind; label: string }[] = [
  { value: "expense", label: "支出" },
  { value: "income", label: "收入" },
  { value: "transfer", label: "轉帳" },
];

function initialState(mode: EntryFormProps["mode"], entry: Entry | undefined, ledgerId: string): FormState {
  if (entry && mode !== "new") {
    const kind: SimpleKind = entry.kind === "income" || entry.kind === "transfer" ? entry.kind : "expense";
    return {
      kind,
      amount: String(entry.amount),
      date: mode === "copy" ? todayISO() : entry.entry_date,
      fromAccountId: entry.from_account_id ?? "",
      toAccountId: entry.to_account_id ?? "",
      categoryId: entry.category_id ?? "",
      memo: entry.memo ?? "",
    };
  }
  const last = readLastAccounts(ledgerId);
  return {
    kind: "expense",
    amount: "",
    date: todayISO(),
    fromAccountId: last.expenseFrom ?? "",
    toAccountId: last.incomeTo ?? "",
    categoryId: "",
    memo: "",
  };
}

export function EntryForm({ ledger, accounts, balances, mode, entry, onDone }: EntryFormProps) {
  const [form, setForm] = useState<FormState>(() => initialState(mode, entry, ledger.id));
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  // 報稅（里程碑 11）：null＝還沒動過，存檔時不改；編輯、複製時先顯示原本那筆的設定
  const [taxChoice, setTaxChoice] = useState<TaxChoice | null>(null);
  const { data: entryTaxes } = useEntryTaxes(ledger.id);
  const existingTax = entry && mode !== "new" ? entryTaxes?.get(entry.id) : undefined;
  const shownTax: TaxChoice = taxChoice ?? { kind: existingTax?.kind ?? null, personId: existingTax?.person_id ?? null };
  // 收據照片（里程碑 11 PR C）：undefined＝沒動。照片跟著交易 id，複製時不帶
  const [receiptChange, setReceiptChange] = useState<ReceiptChange>();
  const existingReceipt = mode === "edit" ? (existingTax?.receipt_path ?? null) : null;
  const save = useSaveEntry();
  const remove = useDeleteEntries();
  const feedback = useFeedback();
  // 存檔前就抓好的類別統計，用來決定這筆要播哪種動畫（超支要立刻提醒）
  const { data: categoryStats } = useCategoryStats(ledger.id, todayISO());
  // 存檔前的目標進度：轉帳或收入進綁定帳戶讓目標第一次達標時，改播加強版撲滿
  const { statuses: goalStatuses } = useGoalStatuses(ledger.id, todayISO());

  const accountsById = new Map(accounts.map((a) => [a.id, a]));
  const nameOf = (id: string) => accountsById.get(id)?.name ?? "？";

  const balanceAccounts = accounts.filter(
    (a) => isBalanceAccount(a) && !a.is_system && (!a.is_archived || a.id === form.fromAccountId || a.id === form.toAccountId),
  );
  const categoryType = form.kind === "income" ? "revenue" : "expense";
  const categories = accounts.filter((a) => a.type === categoryType);

  const amountResult = evaluateAmount(form.amount);

  let previewLines: Line[] | null = null;
  if (amountResult.ok) {
    try {
      previewLines = linesForEntry({
        kind: form.kind,
        amount: amountResult.value,
        fromAccountId: form.fromAccountId,
        toAccountId: form.toAccountId,
        categoryId: form.categoryId,
        accountsById,
      });
    } catch {
      previewLines = null;
    }
  }

  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));

  const changeKind = (kind: SimpleKind) =>
    setForm((f) => {
      const last = readLastAccounts(ledger.id);
      let from = f.fromAccountId;
      let to = f.toAccountId;
      if (kind === "expense" && !from) from = last.expenseFrom ?? "";
      if (kind === "income" && !to) to = last.incomeTo ?? "";
      if (kind === "transfer") {
        // 轉帳優先用上次轉帳的帳戶；兩邊不能相同，相同就清空轉入讓使用者選
        from = last.transferFrom ?? from;
        to = last.transferTo ?? to;
        if (from && from === to) to = "";
      }
      const category = accountsById.get(f.categoryId);
      const keepCategory =
        category && ((kind === "expense" && category.type === "expense") || (kind === "income" && category.type === "revenue"));
      return { ...f, kind, fromAccountId: from, toAccountId: to, categoryId: keepCategory ? f.categoryId : "" };
    });

  const validate = (): string | null => {
    if (!amountResult.ok) return amountResult.error;
    if (!form.date) return "請選擇日期";
    if (form.kind === "expense" && !form.fromAccountId) return "請選擇付款帳戶";
    if (form.kind === "income" && !form.toAccountId) return "請選擇存入帳戶";
    if (form.kind === "transfer") {
      if (!form.fromAccountId) return "請選擇轉出帳戶";
      if (!form.toAccountId) return "請選擇轉入帳戶";
      if (form.fromAccountId === form.toAccountId) return "轉出與轉入帳戶不能相同";
    }
    if (form.kind !== "transfer" && !form.categoryId) return "請選擇類別";
    if (form.memo.length > 100) return "備註最多 100 字";
    return null;
  };

  /** 要寫的報稅設定：不是支出時清掉舊的；有動過照動過的；複製時帶上原本那筆的 */
  const taxToSave = (): { kind: TaxOverride | null; personId: string | null } | undefined => {
    if (form.kind !== "expense") return mode === "edit" && existingTax ? { kind: null, personId: null } : undefined;
    if (taxChoice) return taxChoice;
    if (mode === "copy" && existingTax) return shownTax;
    return undefined;
  };

  /** 要存的照片變更：不是支出就不動（整列會被刪掉）；不算進報稅時不放新照片 */
  const receiptToSave = (): ReceiptChange | undefined => {
    if (form.kind !== "expense" || !receiptChange) return undefined;
    if (receiptChange.action === "set" && !effectiveTaxKind({ kind: "expense", category_id: form.categoryId }, shownTax, accountsById)) {
      return undefined;
    }
    return receiptChange;
  };

  const submit = async (andNew: boolean) => {
    setSubmitted(true);
    const problem = validate();
    if (problem || !amountResult.ok) {
      setError(problem ?? "請檢查輸入");
      return;
    }
    setError(undefined);
    try {
      await save.mutateAsync({
        id: mode === "edit" ? entry?.id : undefined,
        ledgerId: ledger.id,
        kind: form.kind,
        date: form.date,
        amount: amountResult.value,
        fromAccountId: form.fromAccountId || null,
        toAccountId: form.toAccountId || null,
        categoryId: form.categoryId || null,
        memo: form.memo,
        accountsById,
        tax: taxToSave(),
        receipt: receiptToSave(),
        currentTax:
          mode === "edit" && existingTax
            ? { kind: existingTax.kind, personId: existingTax.person_id, receiptPath: existingTax.receipt_path ?? null }
            : undefined,
      });
      writeLastAccounts(
        ledger.id,
        form.kind === "expense"
          ? { expenseFrom: form.fromAccountId }
          : form.kind === "income"
            ? { incomeTo: form.toAccountId }
            : { transferFrom: form.fromAccountId, transferTo: form.toAccountId },
      );
      toast.success(mode === "edit" ? "已更新交易" : "已記一筆");
      const reached = goalReachedBySave({
        kind: form.kind,
        amount: amountResult.value,
        date: form.date,
        today: todayISO(),
        toAccountId: form.toAccountId || null,
        statuses: goalStatuses,
        isEdit: mode === "edit",
      });
      feedback.play(
        reached
          ? { kind: "achieved", amount: amountResult.value, label: reached.goal.name }
          : feedbackForSave({
              kind: form.kind,
              amount: amountResult.value,
              date: form.date,
              today: todayISO(),
              category: form.categoryId ? accountsById.get(form.categoryId) : null,
              toAccount: form.toAccountId ? accountsById.get(form.toAccountId) : null,
              stats: categoryStats,
              previous: mode === "edit" && entry ? { amount: Number(entry.amount), date: entry.entry_date, categoryId: entry.category_id } : null,
            }),
      );
      if (andNew) {
        setForm((f) => ({ ...f, amount: "", categoryId: "", memo: "" }));
        setTaxChoice(null);
        setReceiptChange(undefined);
        setSubmitted(false);
        amountRef.current?.focus();
      } else {
        onDone();
      }
    } catch (err) {
      setError(translateDbError(err));
    }
  };

  const confirmRemove = async () => {
    if (!entry) return;
    try {
      await remove.mutateAsync({ ledgerId: ledger.id, ids: [entry.id] });
      toast.success("已刪除交易");
      setConfirmDelete(false);
      onDone();
    } catch (err) {
      toast.error(translateDbError(err));
    }
  };

  const busy = save.isPending || remove.isPending;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit(false);
      }}
      className="grid gap-4"
    >
      <div className="grid grid-cols-3 gap-1 rounded-full bg-muted p-1.5" role="radiogroup" aria-label="交易種類">
        {KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            role="radio"
            aria-checked={form.kind === k.value}
            onClick={() => changeKind(k.value)}
            className={cn(
              "rounded-full px-3 py-2 text-sm font-bold transition-colors",
              form.kind === k.value ? "bg-foreground text-background shadow-paper" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {k.label}
          </button>
        ))}
      </div>

      <Field label="金額" htmlFor="entry-amount">
        <AmountInput id="entry-amount" value={form.amount} onChange={(v) => patch({ amount: v })} inputRef={amountRef} showError={submitted} />
      </Field>

      <Field label="日期" htmlFor="entry-date">
        <div className="flex gap-2">
          <Input id="entry-date" type="date" value={form.date} onChange={(e) => patch({ date: e.target.value })} required className="flex-1" />
          <Button type="button" variant="outline" size="sm" onClick={() => patch({ date: todayISO() })}>
            今天
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => patch({ date: yesterdayISO() })}>
            昨天
          </Button>
        </div>
      </Field>

      {form.kind === "expense" && (
        <Field label="付款帳戶" htmlFor="entry-from">
          <AccountSelect id="entry-from" accounts={balanceAccounts} balances={balances} value={form.fromAccountId} onChange={(id) => patch({ fromAccountId: id })} />
        </Field>
      )}
      {form.kind === "income" && (
        <Field label="存入帳戶" htmlFor="entry-to">
          <AccountSelect id="entry-to" accounts={balanceAccounts} balances={balances} value={form.toAccountId} onChange={(id) => patch({ toAccountId: id })} />
        </Field>
      )}
      {form.kind === "transfer" && (
        <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
          <Field label="轉出帳戶" htmlFor="entry-from">
            <AccountSelect id="entry-from" accounts={balanceAccounts} balances={balances} value={form.fromAccountId} onChange={(id) => patch({ fromAccountId: id })} />
          </Field>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="mb-0.5"
            aria-label="交換轉出與轉入帳戶"
            title="交換"
            onClick={() => patch({ fromAccountId: form.toAccountId, toAccountId: form.fromAccountId })}
          >
            <ArrowLeftRight className="size-4" aria-hidden />
          </Button>
          <Field label="轉入帳戶" htmlFor="entry-to">
            <AccountSelect id="entry-to" accounts={balanceAccounts} balances={balances} value={form.toAccountId} onChange={(id) => patch({ toAccountId: id })} />
          </Field>
        </div>
      )}

      {form.kind !== "transfer" && (
        <Field label="類別" htmlFor="entry-category">
          <CategorySelect id="entry-category" categories={categories} value={form.categoryId} onChange={(id) => patch({ categoryId: id })} />
        </Field>
      )}

      {form.kind === "expense" && (
        <TaxFields
          ledgerId={ledger.id}
          categoryId={form.categoryId}
          accountsById={accountsById}
          value={shownTax}
          onChange={setTaxChoice}
          receipt={{ existingPath: existingReceipt, change: receiptChange, onChange: setReceiptChange, entryDate: form.date }}
        />
      )}

      <Field label="備註" htmlFor="entry-memo" hint="選填，最多 100 字">
        <Input id="entry-memo" value={form.memo} onChange={(e) => patch({ memo: e.target.value })} maxLength={100} placeholder="例如：午餐、10 月房租" />
      </Field>

      <PostingPreview lines={previewLines} nameOf={nameOf} />

      <FormError message={error} />

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {mode === "edit" && (
          <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={() => setConfirmDelete(true)} disabled={busy}>
            <Trash className="size-4" aria-hidden />
            刪除
          </Button>
        )}
        {mode !== "edit" && (
          <Button type="button" variant="outline" onClick={() => void submit(true)} disabled={busy}>
            儲存並再記一筆
          </Button>
        )}
        <Button type="submit" disabled={busy}>
          {save.isPending ? "儲存中…" : "儲存"}
        </Button>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="刪除這筆交易？"
        description="刪除後帳戶餘額會立即還原，無法復原。"
        confirmLabel="刪除"
        destructive
        pending={remove.isPending}
        onConfirm={() => void confirmRemove()}
      />
    </form>
  );
}
