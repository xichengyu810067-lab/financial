"use client";

import { useState } from "react";
import { Check, LogOut } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { cn } from "cn";
import { Field } from "@/components/form-field";
import { NotebookCover } from "@/components/journal/notebook-cover";
import { PageHeader } from "@/components/page-header";
import { useAccent } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useSignOut } from "@/lib/auth/use-sign-out";
import { ACCENTS, COVER_COLORS, COVER_MATERIALS, coverColorOf, coverMaterialOf } from "@/lib/brand";
import { throwIfFailed } from "@/lib/ledger/db";
import { translateDbError } from "@/lib/ledger/errors";
import { useLedger, useProfile, useUpdateLedger, useUpdateProfile } from "@/lib/ledger/queries";
import type { Ledger, Profile } from "@/lib/ledger/types";
import { AiUsageCard } from "./ai-usage-card";
import { BackupCard } from "./backup-card";
import { CarrierCard } from "./carrier-card";
import { CategoryRulesCard } from "./category-rules-card";
import { TaxPeopleCard } from "./tax-people-card";
import { YearReviewOrderCard } from "./year-review-order-card";

export function SettingsView({ aiRead = false }: { aiRead?: boolean }) {
  const ledgerQuery = useLedger();
  const { data: ledger } = ledgerQuery;
  const profileQuery = useProfile();
  const { data: profile } = profileQuery;

  throwIfFailed(ledgerQuery, profileQuery);
  if (!ledger || !profile) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-48 w-full rounded-[18px]" />
        <Skeleton className="h-32 w-full rounded-[18px]" />
      </div>
    );
  }

  // key 讓資料重新載入（例如儲存後）時表單以新值重新初始化
  return (
    <SettingsForm
      key={`${ledger.id}:${ledger.name}:${ledger.start_date}:${ledger.monthly_spending_limit}:${profile.display_name}:${profile.slogan}`}
      ledger={ledger}
      profile={profile}
      aiRead={aiRead}
    />
  );
}

function SettingsForm({ ledger, profile, aiRead }: { ledger: Ledger; profile: Profile & { email: string | null }; aiRead: boolean }) {
  const updateLedger = useUpdateLedger();
  const updateProfile = useUpdateProfile();
  const { signingOut, signOut } = useSignOut();

  const [ledgerName, setLedgerName] = useState(ledger.name);
  const [startDate, setStartDate] = useState(ledger.start_date);
  const [spendingLimit, setSpendingLimit] = useState(ledger.monthly_spending_limit === null ? "" : String(ledger.monthly_spending_limit));
  const [displayName, setDisplayName] = useState(profile.display_name ?? "");
  const [slogan, setSlogan] = useState(profile.slogan ?? "");

  const saveLedger = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ledgerName.trim()) return toast.error("請輸入帳本名稱");
    if (!startDate) return toast.error("請選擇起始日");
    const limitRaw = spendingLimit.trim();
    const limit = limitRaw === "" ? null : Number(limitRaw);
    if (limit !== null && (!Number.isFinite(limit) || limit < 0)) return toast.error("每月總支出上限請輸入 0 以上的金額");
    // 用 mutateAsync：存完會重抓帳本，表單以新的 key 重新掛載，mutate 的 onSuccess 會因元件卸載而不觸發
    updateLedger
      .mutateAsync({ id: ledger.id, name: ledgerName.trim(), start_date: startDate, monthly_spending_limit: limit })
      .then(() => toast.success("已儲存帳本設定"), (err) => toast.error(translateDbError(err)));
  };

  const saveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    updateProfile
      .mutateAsync({
        id: profile.id,
        display_name: displayName.trim() || (profile.email?.split("@")[0] ?? ""),
        slogan: slogan.trim() || null,
      })
      .then(() => toast.success("已儲存個人資料"), (err) => toast.error(translateDbError(err)));
  };

  return (
    <>
      <PageHeader title="設定" description="帳本、個人資料、外觀、手機條碼、分類規則與備份。" />
      <div className="grid gap-6">
        <Card>
          <form onSubmit={saveLedger}>
            <CardHeader>
              <CardTitle>帳本</CardTitle>
              <CardDescription>起始日改變時，所有期初餘額的日期會一起更新。</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 pt-4 sm:grid-cols-2">
              <Field label="帳本名稱" htmlFor="ledger-name">
                <Input id="ledger-name" value={ledgerName} onChange={(e) => setLedgerName(e.target.value)} maxLength={30} required />
              </Field>
              <Field label="起始日" htmlFor="start-date">
                <Input id="start-date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
              </Field>
              <Field label="每月總支出上限" htmlFor="spending-limit" hint="跨類別的總額，留空代表不設；設了之後今天這一頁會多一張「這個月還能花」卡。" className="sm:col-span-2">
                <Input id="spending-limit" inputMode="decimal" placeholder="例如 25000" value={spendingLimit} onChange={(e) => setSpendingLimit(e.target.value)} />
              </Field>
            </CardContent>
            <CardFooter className="justify-end">
              <Button type="submit" disabled={updateLedger.isPending}>
                {updateLedger.isPending ? "儲存中…" : "儲存"}
              </Button>
            </CardFooter>
          </form>
        </Card>

        <CoverCard ledger={ledger} slogan={slogan.trim() || profile.slogan} />

        <Card>
          <form onSubmit={saveProfile}>
            <CardHeader>
              <CardTitle>個人資料</CardTitle>
              <CardDescription>顯示名稱出現在右上角與問候語；小標語出現在儀表板問候語下方。</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 pt-4 sm:grid-cols-2">
              <Field label="顯示名稱" htmlFor="display-name">
                <Input id="display-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} />
              </Field>
              <Field label="Email" htmlFor="email" hint="登入帳號，目前不提供修改">
                <Input id="email" value={profile.email ?? ""} readOnly disabled />
              </Field>
              <Field label="小標語" htmlFor="slogan" hint="給自己的一句話，最多 40 字" className="sm:col-span-2">
                <Input id="slogan" value={slogan} onChange={(e) => setSlogan(e.target.value)} maxLength={40} placeholder="例如：每一筆都算數。" className="font-hand text-base" />
              </Field>
            </CardContent>
            <CardFooter className="justify-end">
              <Button type="submit" disabled={updateProfile.isPending}>
                {updateProfile.isPending ? "儲存中…" : "儲存"}
              </Button>
            </CardFooter>
          </form>
        </Card>

        <AppearanceCard profile={profile} />

        <YearReviewOrderCard profile={profile} />

        <CarrierCard profile={profile} />

        <TaxPeopleCard ledgerId={ledger.id} />

        <CategoryRulesCard ledgerId={ledger.id} />

        {aiRead && <AiUsageCard />}

        <BackupCard ledgerId={ledger.id} />

        <Card>
          <CardHeader>
            <CardTitle>帳號</CardTitle>
            <CardDescription>登出後需要重新輸入密碼才能進入。</CardDescription>
          </CardHeader>
          <CardFooter>
            <Button variant="outline" disabled={signingOut} onClick={signOut}>
              <LogOut className="size-4" aria-hidden />
              {signingOut ? "登出中…" : "登出"}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </>
  );
}

/** 封面：材質與顏色，點一下就存到帳本，封面頁會跟著換 */
function CoverCard({ ledger, slogan }: { ledger: Ledger; slogan: string | null }) {
  const updateLedger = useUpdateLedger();
  const material = coverMaterialOf(ledger.cover_material);
  const color = coverColorOf(ledger.cover_color);

  const save = (patch: { cover_material?: string; cover_color?: string }) =>
    updateLedger.mutate({ id: ledger.id, ...patch }, { onError: (err) => toast.error(translateDbError(err)) });

  return (
    <Card>
      <CardHeader>
        <CardTitle>封面</CardTitle>
        <CardDescription>點一下就套用；封面上的名稱與標語來自帳本名稱與小標語。</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 pt-4 md:grid-cols-[auto_1fr] md:items-center">
        <NotebookCover name={ledger.name} slogan={slogan} material={material} color={color.id} size="md" className="mx-auto" />
        <div className="grid gap-5">
          <div className="grid gap-2">
            <span className="text-sm font-bold text-muted-foreground">材質</span>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="封面材質">
              {COVER_MATERIALS.map((m) => {
                const selected = m.id === material;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={m.description}
                    onClick={() => save({ cover_material: m.id })}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-full border bg-card py-1.5 pr-3.5 pl-1.5 text-sm transition-colors",
                      selected ? "border-foreground font-bold" : "border-line text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span aria-hidden className={cn("size-6 rounded-full", `cover-${m.id}`)} style={{ backgroundColor: color.hex }} />
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid gap-2">
            <span className="text-sm font-bold text-muted-foreground">顏色</span>
            <div className="flex flex-wrap gap-3" role="radiogroup" aria-label="封面顏色">
              {COVER_COLORS.map((c) => {
                const selected = c.id === color.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={c.label}
                    title={c.label}
                    onClick={() => save({ cover_color: c.id })}
                    className={cn(
                      "relative size-11 rounded-full border-[3px] transition-transform hover:scale-105",
                      selected ? "border-foreground" : "border-card shadow-[0_0_0_1px_var(--line)]",
                    )}
                    style={{ backgroundColor: c.hex }}
                  >
                    {selected && (
                      <span className="absolute inset-0 flex items-center justify-center" style={{ color: c.ink }}>
                        <Check className="size-5" aria-hidden strokeWidth={3} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {updateLedger.isPending ? "儲存中…" : "翻書動畫只在進入帳本時播一次；系統設定「減少動態」時直接進入。"}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

/** 外觀：深淺色與主題色貼紙存在這台裝置；記帳動畫開關存在帳號。 */
function AppearanceCard({ profile }: { profile: Profile }) {
  const { theme, setTheme } = useTheme();
  const { accent, setAccent } = useAccent();
  const updateProfile = useUpdateProfile();
  const animationsOn = profile.animations_enabled;
  const setAnimations = (enabled: boolean) =>
    updateProfile.mutate(
      { id: profile.id, animations_enabled: enabled },
      { onSuccess: () => toast.success(enabled ? "記帳後會播放動畫" : "已關閉記帳動畫"), onError: (err) => toast.error(translateDbError(err)) },
    );

  const modes = [
    { value: "light", label: "淺色" },
    { value: "dark", label: "深色" },
    { value: "system", label: "跟隨系統" },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>外觀</CardTitle>
        <CardDescription>主題色會套到標誌字、主要按鈕與目前分頁；深淺色與主題色存在這台裝置，記帳動畫開關存在帳號。</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5 pt-4">
        <div className="grid gap-2">
          <span className="text-sm font-bold text-muted-foreground">記帳後的動畫</span>
          <div className="inline-flex w-fit gap-1 rounded-full bg-muted p-1" role="radiogroup" aria-label="記帳後的動畫">
            {[
              { value: true, label: "播放" },
              { value: false, label: "關閉" },
            ].map((option) => (
              <button
                key={String(option.value)}
                type="button"
                role="radio"
                aria-checked={animationsOn === option.value}
                disabled={updateProfile.isPending}
                onClick={() => animationsOn !== option.value && setAnimations(option.value)}
                className={cn(
                  "rounded-full px-4 py-1.5 text-sm transition-colors",
                  animationsOn === option.value ? "bg-card font-bold shadow-paper" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">存錢時硬幣掉進撲滿、一般支出蓋「已記」章、花過頭時紙鈔飛走；每段不到一秒半。系統設定「減少動態」時只留靜態印章；超支的提醒不受此開關影響。</p>
        </div>
        <div className="grid gap-2">
          <span className="text-sm font-bold text-muted-foreground">深淺色</span>
          <div className="inline-flex w-fit gap-1 rounded-full bg-muted p-1" role="radiogroup" aria-label="深淺色">
            {modes.map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={theme === m.value}
                onClick={() => setTheme(m.value)}
                className={cn(
                  "rounded-full px-4 py-1.5 text-sm transition-colors",
                  theme === m.value ? "bg-card font-bold shadow-paper" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-2">
          <span className="text-sm font-bold text-muted-foreground">主題色</span>
          <div className="flex flex-wrap gap-4" role="radiogroup" aria-label="主題色">
            {ACCENTS.map((a) => {
              const selected = a.id === accent;
              return (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={a.label}
                  title={a.label}
                  onClick={() => setAccent(a.id)}
                  className={cn(
                    "relative size-14 rounded-full border-[3px] shadow-[0_3px_0_var(--line)] transition-transform hover:scale-105",
                    selected ? "border-foreground" : "border-card",
                  )}
                  style={{ backgroundImage: `linear-gradient(to top right, ${a.from}, ${a.to})` }}
                >
                  {selected && (
                    <span className="absolute inset-0 flex items-center justify-center text-[var(--ink-on-accent)]">
                      <Check className="size-5" aria-hidden strokeWidth={3} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
