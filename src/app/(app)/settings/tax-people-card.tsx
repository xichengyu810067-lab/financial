"use client";

import { useState } from "react";
import { Pencil, Trash } from "lucide-react";
import { toast } from "sonner";
import { Field, FormError } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { translateDbError } from "@/lib/ledger/errors";
import { useDeleteTaxPerson, useSaveTaxPerson, useTaxPeople } from "@/lib/ledger/tax";
import { SELF_LABEL, TAX_RELATION_LABELS, type TaxPerson, type TaxRelation } from "@/lib/ledger/tax-model";

const NAME_MAX = 20;

/** 刪不掉時（已經有交易用到）給一句看得懂的話 */
function deleteError(err: unknown, name: string): string {
  const message = err instanceof Error ? err.message : String(err);
  return /foreign key|violates|restrict/i.test(message) ? `已經有交易算在「${name}」身上，不能刪除；可以改名` : translateDbError(err);
}

/**
 * 報稅對象（里程碑 11）：本人一定有；可以加配偶（最多一位）和家人。
 * 記帳時可以選這筆是誰的；有配偶時，報稅分頁的標準扣除額用夫妻的金額。
 */
export function TaxPeopleCard({ ledgerId }: { ledgerId: string }) {
  const { data: people, isPending } = useTaxPeople(ledgerId);
  const save = useSaveTaxPerson();
  const remove = useDeleteTaxPerson();
  const hasSpouse = people?.some((p) => p.relation === "spouse") ?? false;
  const [relation, setRelation] = useState<TaxRelation>("family");
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const addRelation: TaxRelation = hasSpouse ? "family" : relation;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("請輸入名字，例如「爸爸」");
    setError(undefined);
    try {
      await save.mutateAsync({ ledgerId, name: trimmed, relation: addRelation, sortOrder: (people?.length ?? 0) + 1 });
      toast.success(`已新增「${trimmed}」`);
      setName("");
    } catch (err) {
      setError(translateDbError(err));
    }
  };

  const relationItems = (["spouse", "family"] as const).map((r) => ({
    value: r,
    label: r === "spouse" && hasSpouse ? "配偶（已經有了）" : TAX_RELATION_LABELS[r],
  }));

  return (
    <Card id="tax-people">
      <CardHeader>
        <CardTitle>報稅對象</CardTitle>
        <CardDescription>記帳時可以選這筆支出是誰的，例如幫爸媽付的保險費。有配偶時，報稅清單的標準扣除額會改用夫妻的金額。</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 pt-4">
        {isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <ul className="grid gap-2" aria-label="報稅對象">
            <li className="flex min-h-11 items-center gap-3 rounded-xl border bg-card px-3 py-1.5">
              <span className="flex-1 font-medium">{SELF_LABEL}</span>
              <span className="text-xs text-muted-foreground">預設，不用新增</span>
            </li>
            {people?.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                busy={save.isPending || remove.isPending}
                onRename={(newName) => save.mutateAsync({ id: person.id, ledgerId, name: newName, relation: person.relation })}
                onDelete={async () => {
                  try {
                    await remove.mutateAsync({ id: person.id, ledgerId });
                    toast.success(`已刪除「${person.name}」`);
                  } catch (err) {
                    toast.error(deleteError(err, person.name));
                  }
                }}
              />
            ))}
          </ul>
        )}

        <form onSubmit={(e) => void add(e)} className="grid gap-3 sm:grid-cols-[9rem_1fr_auto] sm:items-end">
          <Field label="關係" htmlFor="tax-person-relation">
            <Select value={addRelation} items={relationItems} onValueChange={(v) => setRelation(v === "spouse" ? "spouse" : "family")}>
              <SelectTrigger id="tax-person-relation" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {relationItems.map((item) => (
                  <SelectItem key={item.value} value={item.value} disabled={item.value === "spouse" && hasSpouse}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="名字" htmlFor="tax-person-name">
            <Input
              id="tax-person-name"
              value={name}
              maxLength={NAME_MAX}
              placeholder={addRelation === "spouse" ? "例如：小美" : "例如：爸爸"}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Button type="submit" disabled={save.isPending}>
            新增
          </Button>
        </form>
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}

function PersonRow({
  person,
  busy,
  onRename,
  onDelete,
}: {
  person: TaxPerson;
  busy: boolean;
  onRename: (name: string) => Promise<unknown>;
  onDelete: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(person.name);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || trimmed === person.name) return setEditing(false);
    try {
      await onRename(trimmed);
      toast.success(`已改名為「${trimmed}」`);
      setEditing(false);
    } catch (err) {
      toast.error(translateDbError(err));
    }
  };

  return (
    <li className="flex min-h-11 items-center gap-2 rounded-xl border bg-card py-1 pr-1 pl-3">
      {editing ? (
        <form onSubmit={(e) => void submit(e)} className="flex flex-1 items-center gap-2">
          <Input
            aria-label={`「${person.name}」的新名字`}
            value={value}
            maxLength={NAME_MAX}
            autoFocus
            onChange={(e) => setValue(e.target.value)}
            className="h-9 flex-1"
          />
          <Button type="submit" size="sm" disabled={busy}>
            儲存
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setValue(person.name);
              setEditing(false);
            }}
          >
            取消
          </Button>
        </form>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate font-medium">{person.name}</span>
          <span className="text-xs text-muted-foreground">{TAX_RELATION_LABELS[person.relation]}</span>
          <Button type="button" variant="ghost" size="icon-lg" aria-label={`把「${person.name}」改名`} disabled={busy} onClick={() => setEditing(true)}>
            <Pencil aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon-lg" aria-label={`刪除「${person.name}」`} disabled={busy} onClick={() => void onDelete()}>
            <Trash aria-hidden />
          </Button>
        </>
      )}
    </li>
  );
}
