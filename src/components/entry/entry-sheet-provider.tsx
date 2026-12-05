"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { ClientOnly } from "@/components/client-only";
import type { Entry } from "@/lib/ledger/entries";
import { EntrySheet } from "./entry-sheet";

export type EntrySheetMode = "new" | "edit" | "copy";

export type EntrySheetState =
  | { open: false; seq: number }
  | { open: true; seq: number; mode: EntrySheetMode; entry?: Entry };

interface EntrySheetApi {
  /** 面板目前是否開著（其他面板可用來避免被「點到外面」關掉） */
  isOpen: boolean;
  openNew: () => void;
  openEdit: (entry: Entry) => void;
  openCopy: (entry: Entry) => void;
  close: () => void;
}

const EntrySheetContext = createContext<EntrySheetApi | null>(null);

/**
 * 全站共用的記帳面板。任何頁面呼叫 useEntrySheet().openNew() 就能記一筆。
 * 面板本身由 <EntrySheetHost /> 畫，外框把它放在伺服器預載登入資料之後，
 * 面板查帳本時直接有資料，不會在資料送到前搶先自己查一次。
 */
export function EntrySheetProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<EntrySheetState>({ open: false, seq: 0 });

  const actions = useMemo<Omit<EntrySheetApi, "isOpen">>(
    () => ({
      openNew: () => setState((s) => ({ open: true, seq: s.seq + 1, mode: "new" })),
      openEdit: (entry) => setState((s) => ({ open: true, seq: s.seq + 1, mode: "edit", entry })),
      openCopy: (entry) => setState((s) => ({ open: true, seq: s.seq + 1, mode: "copy", entry })),
      close: () => setState((s) => ({ open: false, seq: s.seq })),
    }),
    [],
  );
  const api = useMemo<EntrySheetApi>(() => ({ ...actions, isOpen: state.open }), [actions, state.open]);

  return (
    <EntrySheetContext.Provider value={api}>
      <EntrySheetStateContext.Provider value={state}>{children}</EntrySheetStateContext.Provider>
    </EntrySheetContext.Provider>
  );
}

const EntrySheetStateContext = createContext<EntrySheetState | null>(null);

/** 記帳面板本體，只在瀏覽器端渲染（裡面有 TanStack Query） */
export function EntrySheetHost() {
  const state = useContext(EntrySheetStateContext);
  const api = useContext(EntrySheetContext);
  if (!state || !api) throw new Error("EntrySheetHost 必須在 EntrySheetProvider 內使用");
  return (
    <ClientOnly>
      <EntrySheet state={state} onClose={api.close} />
    </ClientOnly>
  );
}

export function useEntrySheet(): EntrySheetApi {
  const ctx = useContext(EntrySheetContext);
  if (!ctx) throw new Error("useEntrySheet 必須在 EntrySheetProvider 內使用");
  return ctx;
}
